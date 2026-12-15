# GitHub Issues

OpenSCRUM connects to **GitHub Issues** on `github.com` so your team can import repository issues, write agreed estimates to a GitHub Project number field or `estimate: N` labels, sync story edits and refinement notes, create issues and action items, track in-progress work in stand-ups and plan milestone capacity.

::: tip New to trackers in OpenSCRUM?
See [Issue trackers overview](../issue-trackers) for how shared connections, importing, sending story changes, creating issues and team defaults work across all trackers. GitHub Enterprise Server is not supported yet.
:::

## Connect GitHub

### Option A: Connect with GitHub (GitHub App) {#connect-with-github}

Where the server operator has [registered a GitHub App](/self-hosting/external-apps#connect-with-github), the **GitHub** box in **Settings → Issue trackers** offers **Connect with GitHub** and **Install the app on another account**:

1. Choose **Connect with GitHub** and authorise the app so OpenSCRUM can verify which accounts you own.
2. If the app is already installed on an account you own, you connect straight away (or pick which account if you own several).
3. Otherwise GitHub prompts you to install the app on your organisation or personal account and choose **All repositories** or specific repositories. You can change repository access on GitHub at any time.

::: info Organisation owner check
Only a GitHub organisation **owner** can connect an organisation installation, because the connection reaches every repository granted to the app. Regular members or outside collaborators cannot connect it and are prompted to ask an owner.
:::

The GitHub App already holds read/write permissions for Issues and organisation Projects (plus read-only Members for the owner check), so there is no separate step to grant write access for sending estimates. OpenSCRUM mints short-lived installation tokens on demand; disconnecting revokes the current token while leaving the app installed (uninstall it under **Settings → Applications → Installed GitHub Apps** on GitHub to remove it completely).

### Option B: Connect with a fine-grained personal access token {#github-token}

1. On GitHub, go to **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Choose the **Resource owner** (your organisation or yourself) and select the repositories under **Repository access**.
3. Under **Permissions**, grant:
   - **Repository → Issues:** Read and write (read-only is enough to import).
   - **Organization → Projects:** Read and write (optional — needed to send estimates to a project's number field and read project board statuses in stand-ups).
4. In OpenSCRUM, paste the token under **Settings → Issue trackers → GitHub** and choose **Connect GitHub**.

A classic PAT also works, though it grants access to every repository the user can see.

## Where estimates go in GitHub {#github-estimates}

Because GitHub Issues have no built-in estimate field, an owner or admin chooses where estimates go under **Where estimates go in GitHub** (shown once sending estimates is enabled):

- **An `estimate: N` label (default):** adds a label such as `estimate: 5` (creating it in the repository on first use) and replaces any previous `estimate:` label. Any card value works. These labels are managed separately from regular story labels.
- **A GitHub Project number field** (e.g. **Roadmap: Points**): writes numeric estimates (`½` as `0.5`) to the chosen number field and adds the issue to the project if it is not already there. Requires organisation **Projects** read/write permission — GitHub does not allow apps or fine-grained tokens to access Projects owned by personal accounts, so personal repositories always use labels.

## How GitHub maps to OpenSCRUM {#github-mapping}

| In OpenSCRUM | In GitHub |
|---|---|
| Project or team | A **repository** (e.g. `acme/web`). Archived repos and repos with Issues disabled are hidden. Up to 1,000 repositories are listed. |
| Story key | Repository name and issue number, e.g. `web#12`, linking to the issue. Pull requests are excluded from imports. |
| Filters | Title/key/number, **Milestone** (open milestones or **No milestone**), **Label** and **State** (**Open** or **Closed**). |
| Description | Issue body in Markdown. |
| Status | **Open** or **Closed**. |
| Labels | Existing repository labels only — OpenSCRUM never creates regular labels (only `estimate: N` labels when configured). |
| Assignee | First assignee on the issue. |
| Issue type | None. |
| Notes (refinement) | A comment on the issue (`Refinement notes: …`), updated in place. |
| Person matching | Matched by **public** GitHub profile email, or by linked GitHub sign-in account (used first). |

### Stand-ups and capacity planning

- **[Daily stand-ups](../standups):** a person's **issues in progress** are their open assigned issues. If an issue is on a connected GitHub Project board, it counts only while its **Status** is **In Progress**; issues not on a board (or when project access is not granted) count while open.
- **[Capacity planning](../capacity#github-milestones):** a team with a GitHub repository [team default](../issue-trackers#team-defaults) plans its **Milestones**. The open milestone due soonest is treated as the current sprint, and velocity averages points across issues closed as completed in the last three closed milestones. Because GitHub milestones have no start date, sprint dates are entered in the plan.
