# Issue trackers overview

OpenSCRUM connects to **Jira** (Cloud & Data Center), **Linear**, **GitHub Issues**, **Azure DevOps Services** and **GitLab** (GitLab.com & self-managed) so you can import issues directly into [planning poker](./planning-poker) and [refinement](./refinement), instead of copying stories by hand.

OpenSCRUM only writes to your tracker when someone explicitly asks it to:

- **Agreed estimates:** written back only after an owner or admin [turns it on](#sending-agreed-estimates).
- **Story edits & refinement notes:** sent only when someone chooses **Send to …** on a story.
- **New issues & action items:** created only when someone clicks **Create in …** or **Send to …**.

## Supported trackers

Pick your tracker for setup steps, OAuth vs. token options, field mapping and estimate rules:

| Tracker | Auth options | Estimates | Stand-ups & capacity | Guide |
|---|---|---|---|---|
| **Jira & Confluence** | Cloud OAuth or API token; Data Center PAT | Story Points (auto-detected) | Sprints & scrum velocity + Confluence publishing | [Jira & Confluence →](./trackers/jira) |
| **Linear** | OAuth or personal API key | Team estimate scale (numeric or T-shirt) | Cycles & velocity + Linear Documents | [Linear →](./trackers/linear) |
| **GitHub Issues** | GitHub App or fine-grained PAT | Project number field or `estimate: N` label | Project board status & milestones | [GitHub Issues →](./trackers/github) |
| **Azure DevOps** | Microsoft Entra ID or PAT | Process field (Story Points/Effort/Size) or custom | Iterations & In Progress category | [Azure DevOps →](./trackers/azure-devops) |
| **GitLab Issues** | OAuth or Personal/Group Access Token | Weight (Premium/Ultimate) or `estimate: N` label (Free) | Iterations or milestones & scoped labels | [GitLab Issues →](./trackers/gitlab) |

## Connecting a tracker

An organisation has one shared connection per tracker. An **owner** or **admin** configures it once under **Settings → Issue trackers**, and everyone in the organisation can import through it. Regular members only see a tracker in **Settings** once it is connected.

::: warning Everyone shares the connection's access
Anyone in your OpenSCRUM organisation can import any issue the connected account can see — and, once [sending estimates](#sending-agreed-estimates) is enabled, write estimates to any issue that account can edit. Connect an account with permissions that match what your team should see and change. Read-only access is sufficient until you want OpenSCRUM to write back.
:::

- **Immediate validation:** OpenSCRUM verifies credentials before saving; invalid tokens are rejected immediately.
- **Encrypted storage:** Tokens and OAuth credentials are encrypted at rest with your organisation's key and are never sent back to browsers.
- **Disconnecting:** An owner or admin can click **Disconnect** at any time. Already-imported stories remain in their meetings with links intact. Disconnecting revokes OAuth grants automatically at Linear and GitLab, and revokes the installation token at GitHub (Atlassian and Microsoft require revoking access in your account's connected apps).

## Importing stories

In a planning poker or refinement session, choose **Import from …** under **Stories** (only connected trackers appear):

1. Select a Jira project, Linear team, GitHub repository, Azure DevOps project/team, or GitLab group/project. If the meeting belongs to a team with [team defaults](#team-defaults), the picker opens there automatically.
2. Narrow down with [filters](#filtering-the-list) and tick the issues you want (selections stay ticked while you search or change filters).
3. Choose **Import**. Issues already in the session are safely skipped.

### Filtering the list {#filtering-the-list}

All filters combine (AND) and reset to empty each time you open the picker:

- **Title, key or number:** substring match on title, full key (e.g. `PAY-214`) or bare issue number (`214`).
- **Status:** unfinished statuses for the project or team (completed/done items are excluded by default).
- **Sprint / Cycle / Iteration / Milestone:** current, next or backlog items (tracker-dependent; see your tracker's guide).
- **Labels, Group, Area path, State:** available on trackers that support them (GitHub, GitLab, Azure DevOps).
- **Custom queries:** **JQL** (Jira) and **WIQL** (Azure DevOps) let you narrow results further inside the chosen project.

### What is copied

Importing copies the issue's **title**, **description**, **status**, **labels**, **assignee** and (where applicable) **issue type**. Descriptions keep Markdown formatting (headings, lists, tables, code, quotes, links); unsafe HTML or `javascript:` links are stripped, and tracker-hosted images or attachments appear as links.

- Lists show up to **50** most recently updated unfinished issues at a time — use search or filters to reach older issues.
- Up to **100** Jira projects/Linear teams or **1,000** GitHub repos/Azure DevOps projects are listed.

### Refreshing stories

Imported stories do not sync automatically in the background. Fetch the latest fields at any time:

- **One story:** choose **Refresh** next to the active story's details.
- **All stories:** choose **Refresh all from …** above the story list.

Refreshing updates the view for everyone in the meeting without touching votes or agreed estimates. Local unsent edits are preserved unless the same field also changed in the tracker (in which case the tracker wins so remote changes are never overwritten).

## Sending agreed estimates {#sending-agreed-estimates}

Once your team agrees on an estimate for an imported story, OpenSCRUM can write it back to the tracker. An owner or admin chooses the mode per tracker in **Settings → Issue trackers**:

| Mode | Behaviour |
|---|---|
| **Don't send estimates** (default) | Nothing is written to the tracker. |
| **Send when someone chooses** | Estimates stay in OpenSCRUM until someone clicks **Send to …** above the story list. |
| **Send as soon as an estimate is saved** | Writes each estimate to the tracker immediately when saved. |

::: tip Start manually
Choose **Send when someone chooses** first to verify field mappings before enabling automatic sending.
:::

### What access is needed

- **API tokens / PATs:** the account must have issue-edit permission (read-only tokens import fine, but sends will fail and report why).
- **OAuth (Jira, Linear, GitLab):** connections start read-only; choose **Connect again to send estimates** in **Settings** to grant write scopes.
- **GitHub App & Azure DevOps (Microsoft):** already include write access with no extra consent step.

Who can send follows who can save estimates: in a [hosted session](./planning-poker#facilitating-a-session), only the host sees the **Send** button. Unsupported card values (such as `?` or a T-shirt size on a numeric-only field) are skipped safely without losing the estimate in OpenSCRUM.

::: details Common estimate send errors
| Message | What to do |
|---|---|
| Tracker would not let OpenSCRUM change the issue. | Token was revoked or lacks edit permission. Reconnect with write access. |
| Issue no longer exists or cannot be seen. | The issue was deleted or moved outside the connection's scope. |
| `WEB-12` has no story points field that can be edited. | Add the Story Points field to the Jira project's edit screen. |
| Linear team accepts `0, 1, 2, 3, 5, 8`, so `21` cannot be stored. | Pick a card on the team's scale or update the team's estimate settings in Linear. |
| `#123` is a Task, which has no Story Points in Azure DevOps. | Estimate the parent story/backlog item, or [choose a custom field](./trackers/azure-devops#azure-devops-estimates). |
| Cannot tell which field holds estimates in this Azure DevOps process. | Select your custom number field under [Azure DevOps estimates](./trackers/azure-devops#azure-devops-estimates). |
:::

## Sending story changes {#sending-story-changes}

During [planning poker](./planning-poker#the-story-s-details) or [refinement](./refinement#the-story-being-discussed), you can edit an imported story's title, description, labels, acceptance criteria and notes. Changes remain local until someone chooses **Review and send** (or **Send to …** in the **⋯** menu), which previews every changed field before writing.

| Field | Sent to tracker as |
|---|---|
| **Title** | Issue title / Jira summary. |
| **Description** | Converted to each tracker's native format (Jira Cloud ADF, Jira Data Center wiki, Markdown, or Azure DevOps HTML). Unchanged rich blocks (attachments, mentions, images) are preserved. |
| **Labels** | Added/removed on the issue (Jira and Azure DevOps allow new labels/tags; Linear and GitHub only allow existing ones). |
| **Acceptance criteria** *(refinement)* | An **Acceptance criteria** checklist section appended/updated in the description (`☐` / `☑` in Azure DevOps). |
| **Notes & decisions** *(refinement)* | A single comment (`Refinement notes: …`) per meeting, updated in place on repeat sends. |

Status, assignee, type and estimate are not modified here. In a hosted meeting, only the host can send or create issues.

### When the issue changed in the tracker {#conflicts}

Before writing, OpenSCRUM re-reads the issue. If anything changed remotely since it was last read, the send is blocked and OpenSCRUM tells you which fields changed. Choose **Refresh**, review the merged story (your edits to untouched fields stay intact), and send again.

::: details Common story send errors
| Message | What to do |
|---|---|
| Issue changed in tracker since it was last read. | Choose **Refresh**, review the story, then send again. |
| Issue was last read before sending was supported. | Refresh the story, then send again. |
| Tracker would not let OpenSCRUM change the issue. | Token expired or lacks edit permission. Reconnect with write access. |
| Issue no longer exists or cannot be seen. | The issue was deleted or moved outside the connection's reach. |
:::

## Creating issues from stories {#creating-issues}

Any manually typed story can be turned into a tracker issue via **⋯ → Create in …**. Pick the destination (pre-filled from your [team defaults](#team-defaults) or organisation action-item default). OpenSCRUM copies the title, description, labels, acceptance criteria and refinement notes, then links the story to the new issue so it can be refreshed and estimated. Duplicate clicks are deduplicated so only one issue is created.

### A Split's new stories

When a refinement story is [split](./refinement#decide-the-outcome), **Create N new stories in …** appears beneath the new titles. Each created issue links back to the original issue (if it came from a tracker). New issues are not automatically added to the current meeting — import them when you are ready to discuss them.

## Sending retrospective action items {#sending-action-items}

When a connected tracker has write access, each [retrospective](./retrospectives#sending-action-items) action item shows a **Send to …** button alongside **Send all open**:

- **Title & link:** uses the action item text and links back to the retrospective (using your server's [`PUBLIC_URL`](/self-hosting/configuration#public-url)).
- **Assignee:** automatically matched by email address in the tracker (left unassigned if no match is found).
- **Destination:** chosen the first time someone sends and remembered per organisation (or overridden per team via [team defaults](#team-defaults)).
- **Sent once:** once linked, the action item displays the issue key and cannot be sent again.

::: details Common action-item creation errors
| Message | What to do |
|---|---|
| Jira requires a custom field (e.g. Epic Name). | Give the field a default in Jira, remove it from the create screen, or pick another issue type. |
| Project or team not found. | The destination was deleted or is no longer visible; pick another destination. |
| Tracker does not allow creating issues there. | Reconnect with write access / check project permissions. |
| Repository has no label "…". | GitHub/Linear only allow existing labels; create it in the tracker or remove it from the story. |
:::

## Team defaults {#team-defaults}

Teams share the organisation's tracker connections, while each team can pick its own default project, team, repository or area path under **Team → Teams → Team settings → Issue trackers**. Team defaults pre-select:

1. The **import picker** in that team's planning poker and refinement meetings.
2. The destination for **retrospective action items** and **newly created stories**.
3. Which **issues in progress** appear in the team's [daily stand-ups](./standups).
4. Which sprints, cycles, iterations or milestones drive the team's [capacity plans](./capacity).

If a saved default is later deleted or becomes inaccessible, OpenSCRUM falls back gracefully to the organisation default and flags it in Team settings.

## Self-hosting requirements & current limitations

- **Outbound HTTPS:** the server connects directly to your tracker APIs (`*.atlassian.net`, `api.linear.app`, `api.github.com`, `dev.azure.com`, `gitlab.com`, or your self-managed Jira Data Center / GitLab hosts). For optional OAuth buttons, see [External apps & SSO](/self-hosting/external-apps); for private CAs, see [Network access](/self-hosting/configuration#network-access).
- **Encryption key:** changing `AUTH_SECRET` (without a separate `ENCRYPTION_KEY`) makes stored tracker tokens unreadable and requires reconnecting.

::: details Not available yet
- Two-way syncing of retrospective action item completion status after creation.
- Automatic background syncing of story edits as you type (changes are always sent explicitly).
- Creating new labels in Linear or GitHub (except GitHub `estimate: N` labels).
- Per-user personal tracker connections (all connections are shared per organisation).
- GitHub Enterprise Server, Azure DevOps Server (on-premises), or Confluence Data Center.
- Per-team custom estimate fields in Azure DevOps (the field override is organisation-wide) or reading Azure DevOps team capacity hours.
- Connecting Azure DevOps via Microsoft Entra ID as a cross-tenant guest (use a PAT instead).
:::
