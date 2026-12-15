# Jira, Linear, GitHub, Azure DevOps and GitLab

OpenSCRUM can connect to Jira (Cloud or Data Center), Linear, GitHub Issues, [Azure DevOps Services](#azure-devops) and [GitLab](#gitlab) (GitLab.com and self-managed) so that you can import issues into a [planning poker](./planning-poker) session or a [refinement](./refinement) meeting as stories, instead of typing them in.

OpenSCRUM reads issues from your tracker. It writes to them only when someone asks it to:

- If an owner or admin turns it on, the [agreed estimate](#sending-agreed-estimates) is written onto the issue a story was imported from. Sending estimates is off until it is turned on.
- A story's title, description and labels, and in refinement its acceptance criteria and notes, are [sent to its issue](#sending-story-changes) when someone chooses **Send to Jira** (or **Linear**, **GitHub**, **Azure DevOps** or **GitLab**) on that story.
- Issues are created only when someone chooses to, from a [typed-in story or a Split](#creating-issues), or from a [retrospective action item](#sending-action-items).

It does not change anything else on issues. Through a Jira Cloud connection, it can also [publish meeting summaries to Confluence](#confluence) when someone chooses to.

## Connecting a tracker

An organisation has one connection to each of Jira, Linear, GitHub, Azure DevOps and GitLab. An **owner** or **admin** sets each up once, in **Settings** under **Issue trackers**, and everyone in the organisation can then import through it.

Other members only see a tracker in **Settings** once it is connected. Until then there is nothing there for them to do, so it is not shown.

::: warning Everyone shares the connection's access
Anyone in your OpenSCRUM organisation can import any issue that the connected account can see, and, once [sending estimates](#sending-agreed-estimates) is on, can have an estimate written to any issue that account can edit. Connect an account whose access matches what your team should see and change. If your tracker lets you limit what a token can do, read-only access is all OpenSCRUM needs unless you want it to send estimates. Then the token also needs permission to edit issues.
:::

### Connect with Linear or Jira (OAuth) {#connect-with-oauth}

Where the person who runs OpenSCRUM has [set it up](/self-hosting/configuration#connect-with-linear-and-jira), the **Linear** and **Jira** boxes have a **Connect with Linear** or **Connect with Jira** button above the token form. Without that setup the button is not shown, and you connect with a token as described below.

1. Choose **Connect with Linear** (or **Jira**). You are taken to the tracker, signed in if you are not already, and asked to allow OpenSCRUM to read your issues.
2. Allow it. You come back to **Settings**, and the box shows **Connected**.

For Jira, if your Atlassian account reaches more than one Jira Cloud site, you are asked which one to connect before it is saved. The connection is for one site; to use another, disconnect and connect again.

OpenSCRUM asks for read access only, so the connection cannot change anything in your tracker, unless you later [connect again with write access](#sending-agreed-estimates) to send estimates. Importing, searching, details and refreshing work exactly as with a token, and everyone in the organisation shares the connection in the same way. OpenSCRUM renews the connection automatically before it runs out, and stores its tokens encrypted, like a pasted token.

If the tracker has stopped accepting the connection, for example because the app was removed from your account there, importing asks for the tracker to be connected again.

Jira Data Center is not connected this way: it is always connected with a personal access token.

### Jira

OpenSCRUM supports **Jira Cloud** (sites whose address ends in `atlassian.net`) and **Jira Data Center** (Jira on your own servers). Choose which in the **Jira** box in **Settings**, under **Issue trackers**. The choice only appears when you [host OpenSCRUM yourself](/self-hosting/configuration#multi-tenant): the hosted service connects to Jira Cloud only.

#### Jira Cloud

To connect without OAuth:

1. Create an API token in your [Atlassian account settings](https://id.atlassian.com/manage-profile/security/api-tokens).
2. In OpenSCRUM, go to **Settings** and, in the **Jira** box under **Issue trackers**, enter:
   - **Jira address** — for example `yourcompany.atlassian.net`. You can paste any address from your Jira site.
   - **Your Jira email address** — the email of the Atlassian account that created the token.
   - **API token** — the token from step 1.
3. Choose **Connect Jira**.

#### Jira Data Center {#jira-data-center}

1. In Jira, open your profile and choose **Personal Access Tokens**, then create a token. Read-only access is all OpenSCRUM needs to import. To [send estimates](#sending-agreed-estimates), the token's user must also be able to edit issues.
2. In OpenSCRUM, in the **Jira** box, choose **Jira Data Center** as the **Jira edition** and enter:
   - **Jira address** — the address you open Jira at, such as `https://jira.yourcompany.com`. If Jira runs under a path, include it, for example `https://intranet.example.com/jira`. The address must start with `https://` (it is assumed if you leave it out), because the token is sent with every request.
   - **Personal access token** — the token from step 1. OpenSCRUM sends it as a Bearer token. There is no email address to enter.
3. Choose **Connect Jira**.

If the connection fails, the message says why:

| Message | What to check |
|---|---|
| Jira did not accept the personal access token. | The token is wrong, expired or revoked. Create a new one. |
| Jira has nothing at that address. | The address is not where Jira lives. Check the path, for example `/jira`. |
| Could not trust the certificate of the Jira server. | The server's certificate comes from a private certificate authority, or is self-signed or expired. See [private certificate authorities](/self-hosting/configuration#network-access). OpenSCRUM never turns certificate checking off. |
| Could not find a server at that Jira address. | The name does not exist from where OpenSCRUM runs. |
| Could not reach Jira. | The server is down, or OpenSCRUM has no network route or firewall access to it. |

Importing, searching, details and refreshing work as for Jira Cloud, using Jira's REST API version 2. Jira Data Center writes descriptions as wiki markup or plain text rather than Jira Cloud's rich format, so they are shown as plain text: headings lose their `h2.` prefix and links show their address, but formatting such as `*bold*` is shown as it was typed.

### Linear

To connect without OAuth:

1. Create a personal API key in Linear's settings, under **Security & access**.
2. In OpenSCRUM, go to **Settings** and, in the **Linear** box under **Issue trackers**, paste it into **API key** and choose **Connect Linear**.

### GitHub {#github}

OpenSCRUM works with GitHub Issues on github.com. A "project" here is a **repository**: you import from one, and new issues and action items go to one.

#### Connect with GitHub (the GitHub App) {#connect-with-github}

Where the person who runs OpenSCRUM has [registered a GitHub App](/self-hosting/configuration#connect-with-github), the **GitHub** box has a **Connect with GitHub** button, and **Install the app on another account**.

1. Choose **Connect with GitHub**. GitHub asks you to sign in to the app, if you have not before, and authorise it. That is how OpenSCRUM checks that you own the account the app is installed on: for an organisation, that you are one of its owners; otherwise, that it is your own account.
2. If the app is already installed on an account you own, you come back to **Settings** connected to it: the box shows **Connected** and the account's name. If you own more than one, you choose which to connect.
3. If it is installed on none of yours yet, GitHub asks where to install it: your organisation, or your own account. Choose it, and choose **All repositories** or only the ones OpenSCRUM should see. You can change that later in GitHub, and OpenSCRUM sees the change straight away. Install it, and you come back connected.

To install the app on an organisation that does not have it, while it is already on another of yours, choose **Install the app on another account** instead, which goes straight to GitHub's install page. Disconnecting leaves the app installed, so **Connect with GitHub** connects it again with nothing to install. If GitHub sends you back from installing without what ties it to your sign-in, **Settings** says the app is installed: choose **Connect with GitHub** to finish.

Only an owner can connect, because the connection reaches every repository the app was given on that account, including ones you might not see yourself. A member of the organisation, or an outside collaborator on one of its repositories, can see the installation but connects nothing: **Settings** says to ask an owner, and an owner can then choose **Connect with GitHub** themselves. Accounts you do not own are not offered. If you are not allowed to install apps on the organisation, GitHub asks its owners to approve it instead, and **Settings** says so: once they have, choose **Connect with GitHub** again, or have an owner do it.

What the connection can do is what the app was given when it was registered: read and write issues, read and write the organisation's projects, and read its members (for the owner check above). So there is no separate step to give it write access for [sending estimates](#sending-agreed-estimates). OpenSCRUM makes a new access token for the installation, from the app's own key, before the last one runs out. Disconnecting revokes the current token. To remove the app itself, uninstall it on GitHub, under the account's **Settings**, **Applications**, **Installed GitHub Apps**.

#### Connect with a personal access token {#github-token}

Without the app, or if you prefer, connect with a fine-grained personal access token:

1. In GitHub, go to **Settings**, **Developer settings**, **Personal access tokens**, **Fine-grained tokens**, and choose **Generate new token**.
2. Choose the **Resource owner**: your organisation, or yourself. Under **Repository access**, choose the repositories to import from.
3. Under **Permissions**, give **Issues** read and write (read-only is enough to import). To send estimates to a [project's number field](#github-estimates), also give the organisation permission **Projects**, read and write. GitHub does not let a fine-grained token, or the GitHub App, reach projects owned by a personal account, so for those, estimates go to labels.
4. In OpenSCRUM, in the **GitHub** box, paste it into **Personal access token** and choose **Connect GitHub**. The box then shows the token's GitHub user.

A classic token works too, but it reaches every repository its user can see.

#### What maps to what {#github-mapping}

| In OpenSCRUM | In GitHub |
|---|---|
| Project or team | A repository, such as `acme/web`. Archived repositories, and those with issues turned off, are not offered. |
| A story's key | The repository and the issue's number, such as `web#12`, linking to the issue. |
| Description | The issue's body, in Markdown as GitHub keeps it. |
| Status | **Open** or **Closed**. |
| Labels | The issue's labels. Only the repository's own labels can be given: OpenSCRUM never creates labels, except for estimates. |
| Assignee | The issue's first assignee. |
| Issue type | None: GitHub issues need no type. |
| Sprint | A milestone, for [filtering the import list](#filtering-the-list). |
| Estimate | A number field of a GitHub project, or an `estimate: N` label. See [GitHub estimates](#github-estimates). |
| Notes (refinement) | A comment on the issue. |
| A person | The GitHub account with the same email address. GitHub only finds an address its owner has made public on their profile. Where someone's OpenSCRUM account is linked to their GitHub account, that is used first. |

In [stand-ups](./standups), a person's **issues in progress** are their open GitHub issues assigned to them. An issue on a project board counts only while its **Status** there is **In Progress**. One on no board counts while it is open. Without access to projects, every open issue assigned to them counts.

In [capacity planning](./capacity#github-milestones), a team whose [default](#team-defaults) is a GitHub repository plans its milestones: the open one due soonest is the current sprint, and velocity is the points of the issues closed as done in the last three closed milestones, read from wherever [estimates are sent](#github-estimates). A milestone has a due date but no start, so the plan's dates are typed in. The **GitHub** box in **Settings** says so too.

### Azure DevOps {#azure-devops}

OpenSCRUM works with **Azure DevOps Services**, at `dev.azure.com` (or an older `yourorganisation.visualstudio.com` address). **Azure DevOps Server**, which runs on your own servers, is not supported yet: an address elsewhere is refused.

A connection is to one Azure DevOps **organisation**, either all of it or one **project** in it. Only someone who administers what they connect can connect it, and Azure DevOps is asked with their own sign-in or token:

- **All of the organisation** takes a **Project Collection Administrator** (who has "Edit instance-level information").
- **One project** takes one of that project's **Project Administrators** (who have "Edit project-level information"). The connection then reaches nothing outside that project: other projects' work items are not listed, imported or changed through it, even where the account could see them.

That check is made again each time someone connects, so someone who is only a contributor cannot hook the organisation up to OpenSCRUM for everyone.

Where OpenSCRUM asks for a "project" (to import from, to send action items to, as a [team default](#team-defaults)), Azure DevOps offers each **project**, and each of its **teams** after it, such as **Fabrikam / Web**. Choosing a team narrows things to that team's area paths, reads sprints from its iterations, and puts new work items in its default area path.

#### Connect with Azure DevOps (Microsoft Entra ID) {#connect-with-azure-devops}

Where the person who runs OpenSCRUM has [given the Microsoft sign-in app access to Azure DevOps](/self-hosting/configuration#connect-with-azure-devops), the **Azure DevOps** box has a **Connect with Azure DevOps** button.

1. Choose **Connect with Azure DevOps**. You sign in with your Microsoft work or school account, and agree to OpenSCRUM using Azure DevOps as you.
2. Back in **Settings**, choose the **Azure DevOps organisation** (the ones your account is a member of are listed), then **What to connect**: **Every project**, if you are a Project Collection Administrator, or one of the projects you are a Project Administrator of. Nothing else is offered.
3. Choose **Connect Azure DevOps**.

The connection acts as you, with what you can do in Azure DevOps, so it can always [send estimates](#sending-agreed-estimates): there is no separate write access to agree to. OpenSCRUM renews its access with Microsoft before it runs out. If Microsoft stops accepting it (your consent was taken back, an administrator revoked your sessions, or it has not been used for 90 days), OpenSCRUM asks for Azure DevOps to be connected again: disconnect it and connect again. Connecting another organisation than before also clears the [estimate field](#azure-devops-estimates) and the place action items go, which belonged to the old one.

Your account needs to be in the Microsoft Entra tenant the organisation is connected to. A guest from another tenant cannot connect this way yet: use a personal access token.

#### Connect with a personal access token {#azure-devops-token}

1. In Azure DevOps, open **User settings**, **Personal access tokens**, and choose **New Token**. Choose the organisation, and give it the scopes **Work Items: Read & write**, **Project and Team: Read**, and **Security: Manage**. Security is only used to check that you administer what you connect: OpenSCRUM never changes any permission. Read-only work items are enough to import, but not to send estimates or changes.
2. In OpenSCRUM, in the **Azure DevOps** box, enter the **Organisation** (its name, such as `yourcompany`, or its address), the token, and, to connect only one project, its name under **Project**. Leave **Project** empty to connect every project.
3. Choose **Connect Azure DevOps**.

A token expires, at the latest a year after it was made. Then OpenSCRUM asks for Azure DevOps to be connected again, with a new token.

#### What maps to what {#azure-devops-mapping}

| In OpenSCRUM | In Azure DevOps |
|---|---|
| Project or team | A project, or a team of a project (its area paths and iterations). |
| A story's key | The work item's number, such as `#123`, linking to the work item. |
| Stories you can import | Backlog items (User Story, Product Backlog Item, Requirement or Issue, by the process) and bugs that are not in a Completed or Removed state. With WIQL, any kind. |
| Description | The work item's **Description**, or for a bug its **Repro Steps**, which is what an Agile, Scrum or CMMI bug shows instead (a bug whose Repro Steps are empty but whose Description is not keeps its Description). Azure DevOps keeps them as HTML: they are read as Markdown, and sent back as HTML to the same field. |
| Status | The work item's **State**. |
| Labels | The work item's **Tags**. Tags are free text: a new one is made the first time it is used. |
| Assignee | **Assigned To**. |
| Issue type | The work item type, such as **User Story** or **Bug**. |
| Sprint | An **iteration** of the team, from its sprint settings. |
| Estimate | **Story Points** (Agile), **Effort** (Scrum and Basic) or **Size** (CMMI), or a field you choose. See [Azure DevOps estimates](#azure-devops-estimates). |
| Notes (refinement) | A comment on the work item. |
| A new story | A work item of the process's backlog type: a **User Story** (Agile), **Product Backlog Item** (Scrum), **Requirement** (CMMI) or **Issue** (Basic). |
| An action item | A **Task**. |
| A person | The Azure DevOps user with the same email address. |

In [stand-ups](./standups), a person's **issues in progress** are the work items assigned to them whose state is in the **In Progress** category of their process, such as **Active**, **Committed** or **Doing**. Tasks count too. A team's [default](#team-defaults) limits them to its project, or to its team's area paths; without one, the first 20 projects the connection can see are asked about.

In [capacity planning](./capacity#azure-devops-iterations), a team plans its Azure DevOps team's iterations, and velocity comes from the last three past iterations.

### GitLab {#gitlab}

OpenSCRUM works with **GitLab.com** and **self-managed GitLab** instances (including instances hosted under a relative path such as `https://git.example.com/gitlab`). A "project" here is a GitLab **project** (shown as `group/project`): you import from a project or across a **group**, and new issues and action items go to a project.

On the hosted service (`MULTI_TENANT=true`), self-managed GitLab URLs must use `https://` and resolve to public internet addresses (localhost and private or link-local network ranges are refused). Self-hosted OpenSCRUM installs may connect to internal HTTPS GitLab servers; if your server uses a private certificate authority, see [private certificate authorities](/self-hosting/configuration#network-access).

#### Connect with GitLab (OAuth) {#connect-with-gitlab}

Where the person who runs OpenSCRUM has [registered a GitLab OAuth application](/self-hosting/configuration#connect-with-gitlab), the **GitLab** box has a **Connect with GitLab** button.

1. Choose **Connect with GitLab**. GitLab asks you to sign in and authorise OpenSCRUM.
2. Allow it. You come back to **Settings**, and the box shows **Connected**.

By default OpenSCRUM asks for the `read_api` scope so it can read issues without changing them. To [send estimates](#sending-agreed-estimates), edit issues or create new ones, choose **Connect again to send estimates** to authorise the `api` scope. OpenSCRUM renews access tokens automatically before they expire, stores all tokens encrypted at rest, and revokes the grant at GitLab when you disconnect.

#### Connect with a personal or group access token {#gitlab-token}

Without an OAuth app, or to connect a self-managed instance or a specific group:

1. In GitLab, create a **Personal Access Token** (under **User settings → Access tokens**) or a **Group Access Token** (under your group's **Settings → Access tokens**):
   - Give it the **`read_api`** scope for importing, stand-ups and capacity planning only.
   - Give it the **`api`** scope to also send agreed estimates, story edits, refinement notes and new issues back to GitLab.
   - For a group access token, give the bot role at least **Reporter** to read issues, or **Developer** to edit issues, set weights/labels and create issues.
2. In OpenSCRUM, in the **GitLab** box under **Issue trackers**, enter:
   - **GitLab address** — leave empty for `https://gitlab.com`, or enter your self-managed GitLab server's `https://` address (such as `https://gitlab.example.com`).
   - **Personal or group access token** — the token from step 1.
3. Choose **Connect GitLab**.

#### Free vs. Premium and Ultimate tiers {#gitlab-tiers}

GitLab reserves issue **Weights** and **Iterations** for Premium and Ultimate tiers. OpenSCRUM adapts automatically with no extra configuration:

- **Agreed estimates:** When the card is a non-negative integer, OpenSCRUM writes it to GitLab's **Weight** field first. If Weight is unavailable on the tier (GitLab Free ignores it) or the card is not a non-negative integer (such as `½` or a T-shirt size), OpenSCRUM falls back cleanly to an `estimate: N` label on the issue (creating the label in the project if needed and replacing any earlier `estimate:` label).
- **Sprints and velocity:** Capacity planning reads **Iterations** when available on the project's group; on GitLab Free (or when no iterations exist), it falls back automatically to **Milestones**. Velocity counts Weight when present, and falls back to `estimate: N` labels otherwise.
- **Import filters:** Milestones, labels and state (`Open` / `Closed`) are always available; the **Iteration** filter appears automatically when the project or group has iterations.

#### What maps to what {#gitlab-mapping}

| In OpenSCRUM | In GitLab |
|---|---|
| Project or team | A project, such as `acme/web`. Archived projects and projects with issues disabled are not offered. Groups can also be chosen in the import picker to browse issues across a group. |
| A story's key | The project name and issue number, such as `web#12`, linking to the issue. |
| Description | The issue's description, in Markdown as GitLab keeps it. |
| Status | **Open** or **Closed**. |
| Labels | The issue's labels (project and ancestor group labels). `estimate: N` labels are managed separately and hidden from story labels. |
| Assignee | The issue's first assignee. |
| Issue type | Shown when not a plain issue (for example **Incident** or **Task**). |
| Sprint | An **iteration** (Premium/Ultimate) or **milestone** (Free or when no iterations exist). |
| Estimate | The issue's **Weight** field (non-negative integer on Premium/Ultimate), or an `estimate: N` label fallback on Free and for non-integer cards. |
| Notes (refinement) | A comment (note) on the issue. |
| A person | The GitLab user matched by email address. |

In [stand-ups](./standups), a person's **issues in progress** are their open GitLab issues assigned to them. If an issue carries a scoped workflow/status label (`workflow::*`, `status::*` or `state::*`), it counts only while that value indicates active work (such as `workflow::in dev`, `status::in progress` or `state::doing`); issues without a scoped workflow label count while open and assigned.

In [capacity planning](./capacity#gitlab-sprints), a team whose [default](#team-defaults) is a GitLab project plans its iterations (when available) or milestones, with start and due dates read from GitLab and velocity averaged from the last three closed iterations or milestones.

### What happens when you connect

OpenSCRUM checks the details with the tracker straight away. If the tracker does not accept them you see a message and nothing is saved.

Once connected, the box is marked **Connected** and shows what it is connected to: your Jira site's address, your Linear workspace's name, your GitHub account's, your Azure DevOps organisation's (and the project's, for a connection to one project), or your GitLab account/group (and host for self-managed GitLab).

The token is encrypted before it is stored in OpenSCRUM's database, and it is never shown again or sent to anyone's browser.

### Disconnecting or replacing a connection

An owner or admin can choose **Disconnect** in a tracker's box and confirm. Stories that were already imported stay in their sessions, with their links.

When a connection was made with OAuth, disconnecting also revokes OpenSCRUM's access at Linear and GitLab, and the installation's current token at GitHub. Atlassian does not let an app revoke its own access, so for Jira the connection is removed from OpenSCRUM and the access itself is removed in your Atlassian account, under **Connected apps**. Microsoft does not either: for Azure DevOps, remove OpenSCRUM's access under **Apps** in your Microsoft account (myapps.microsoft.com), or have a tenant administrator remove it.

To use a different account or token, disconnect and connect again.

If a tracker stops accepting the saved token — for example because the token was revoked or has expired — importing shows a message asking for the tracker to be connected again.

## Importing stories

In a planning poker session, under **Stories**, choose **Import from Jira**, **Import from Linear**, **Import from GitHub**, **Import from Azure DevOps** or **Import from GitLab**. Only connected trackers are offered.

1. Choose the Jira **project**, Linear **team**, GitHub **repository**, Azure DevOps **project or team**, or GitLab **group / project** to import from.
2. Narrow the list down with the [filters](#filtering-the-list) if you need to, then tick the issues you want. Issues you have already ticked stay ticked while you search and filter.
3. Choose **Import**.

Each imported issue becomes a story, in the order shown in the list. The story shows the issue's key (such as `WEB-12`), which links to the issue in your tracker.

In a meeting that belongs to a [team](./accounts-and-organisations#teams), the picker opens on the project or team chosen in the [team's defaults](#team-defaults), and you can still choose another.

### Filtering the list {#filtering-the-list}

The filters sit in a row under the project or team, and they combine: an issue is listed only if it matches all of them. Each starts empty, which means all, every time the picker opens. **Clear filters** empties them all again, back to the full list.

- **Title, key or number:** part of an issue's title, or its key, such as `PAY-214`, or just its number, `214`, which finds that issue in the chosen project or team as well as titles with the number in them.
- **Sprint** (Jira) or **Cycle** (Linear): the current one, the next one, or only issues in neither. The names come from the tracker. In Jira, **Backlog (no sprint)** means issues in no sprint that is running or still to come, so it includes unfinished issues left over from a closed sprint; in Linear, **No cycle** means issues in no cycle. A Jira project's sprints come from its scrum boards, as for [capacity planning](./capacity). If it has only a kanban board, or a Linear team has no cycles, there is no sprint or cycle filter.
- **Status:** the tracker's own statuses for that project or team, leaving out the finished ones, which are never listed.
- **Milestone** (GitHub and GitLab): any of the repository's or project's open milestones (including ancestor group milestones in GitLab), or **No milestone**.
- **Group** and **Iteration** (GitLab): narrow to a GitLab group (importing across all projects in the group or picking one project inside it), and filter by an open iteration when Iterations are enabled on your GitLab tier.
- **Label** (GitHub and GitLab): one of the repository's, project's or group's labels.
- **State** (GitHub and GitLab): **Open**, as at first, or **Closed**, to import closed issues too.
- **JQL** (Jira only): any JQL, to narrow the list further, such as `labels = checkout` or `assignee = currentUser()`. It is added to the picker's own query in brackets, so it only ever narrows the issues of the chosen project, and runs with the connected account's access. Any `ORDER BY` is left out, as the list is always most recently updated first. If Jira will not run the JQL, its own message is shown where the list would be.
- **Iteration** (Azure DevOps): the team's current iteration, its next one, or **Backlog (no iteration)**, the team's backlog iteration itself. For a project with several teams, the iterations of its first teams are offered; choose a team, rather than the project, for its own.
- **Area path** (Azure DevOps): one of the project's area paths, with the paths under it.
- **WIQL** (Azure DevOps only): the conditions of a WIQL query, such as `[System.Tags] CONTAINS 'checkout'` or `[System.AssignedTo] = @Me`, or a whole query pasted from Azure DevOps, of which its conditions are used. They are added to the picker's own in brackets, and what comes back is checked to be in the chosen project. With WIQL, work items of any kind are listed, such as tasks, not only backlog items and bugs. If Azure DevOps will not run it, its own message is shown where the list would be.

### What is copied

Importing copies the issue's title, description, status, labels and assignee, and in Jira its issue type (such as Story or Bug). While the story is being estimated, these are shown under its title, so nobody needs to share the tracker on screen. See [Planning poker](./planning-poker#the-story-s-details).

- Descriptions keep their formatting: headings, lists, tables, code, quotes and links.
- Images and attachments are not shown. They need a sign-in to the tracker, so an image appears as a link to open it, and a Jira attachment as a link to the issue.
- Anything in a description that could run code in the browser, such as HTML or `javascript:` links, is removed.

### Refreshing stories

Imported stories do not change on their own when the issue changes in your tracker. To fetch the latest title and details:

- for the story being estimated, choose **Refresh** next to its details;
- for every imported story in the session, choose **Refresh all from Jira** (or Linear) above the list of stories.

Refreshing updates the stories for everyone in the session. It never changes an agreed estimate or the votes. A title, description or labels changed in the meeting and [not sent yet](#sending-story-changes) are kept, unless the same thing was changed in the tracker too: then the tracker's wins, so nothing in the tracker is ever written over. If an issue has been deleted, or the connection can no longer see it, you are told which, and the story is kept as it was. If a tracker cannot be reached, or is no longer connected, the stories from it are left as they were and you see why.

Things to know:

- **Which issues are listed:** up to 50 unfinished issues, most recently updated first. In Jira, unfinished means any status that is not in the "Done" category; in Linear, anything that is not completed, cancelled or a duplicate; in GitHub, open issues (pull requests are left out); in Azure DevOps, backlog items and bugs in a state that is not in the Completed or Removed category. Use the search or the filters to find issues beyond the first 50.
- **Which projects and teams are listed:** the first 100 that the connected account can see, for GitHub up to 1,000 repositories, and for Azure DevOps up to 1,000 projects, each with its teams.
- **Importing twice:** an issue that is already in the session is skipped, so it is safe to import overlapping selections.
- **No automatic syncing:** changes in your tracker reach a story when someone [refreshes](#refreshing-stories) it.
- **Changes stay here until sent:** an imported story's title, description and labels can be changed in the meeting, and reach the tracker only when someone [sends them](#sending-story-changes).

## Sending agreed estimates {#sending-agreed-estimates}

After the team agrees an estimate on a story that was imported from Jira, Linear, GitHub or Azure DevOps, OpenSCRUM can write it onto the issue, so nobody has to copy it across by hand.

- **Linear:** the issue's **Estimate**.
- **Jira Cloud and Jira Data Center:** the issue's story points. The story points field has a different name and id on every site: **Story point estimate** in team-managed projects, often a custom **Story Points** field in company-managed ones. OpenSCRUM finds it in the issue's own field list, so nothing needs configuring. If the issue's project has no story points field on its edit screen, the story says so.
- **GitHub:** a number field of a GitHub project, or an `estimate: N` label. See [GitHub estimates](#github-estimates).
- **Azure DevOps:** the field the project's process keeps estimates in, or one you choose. See [Azure DevOps estimates](#azure-devops-estimates).
- **GitLab:** the issue's **Weight** field when available on your tier and the card is a non-negative integer, or an `estimate: N` label fallback on GitLab Free and for non-integer cards. See [GitLab tiers](#gitlab-tiers).

Only the estimate is changed. A story typed into OpenSCRUM has no issue to send its estimate to until it is [created in the tracker](#creating-issues).

### Turning it on

An owner or admin chooses, for each connected tracker, in **Settings** under **Issue trackers**, in **Send agreed estimates to Jira** (or **Linear**):

| Choice | What happens |
|---|---|
| **Don't send estimates** | Nothing is written to the tracker. This is how every connection starts. |
| **Send when someone chooses** | Estimates are saved in OpenSCRUM as usual. Someone chooses **Send to Jira** (or **Linear**), above the session's list of stories, to write them all. |
| **Send as soon as an estimate is saved** | Each estimate is written to the issue the moment it is saved. |

Turning sending on never makes it automatic: choose **Send when someone chooses** first, to see how it behaves before letting it write on its own.

### What access is needed

- **A token** (a Jira API token or personal access token, or a Linear API key) needs to belong to an account that can edit issues. A read-only token imports fine, but every send fails and says so on the story.
- **A connection made with OAuth** asks for read access only, so it cannot send estimates until you connect again. For a connection that has not been given write access, the choice above is replaced by a **Connect again to send estimates** button. It takes you back to Linear or Atlassian to agree to OpenSCRUM changing issues (Linear's `write` scope, Jira's `write:jira-work` and `read:jira-user` scopes, and for Jira also [the Confluence scopes](#confluence-scopes)), and then the choice appears. Connecting again without write access turns sending off.
- **The GitHub App** can always be told to send: what it may change is the permissions it was registered with.
- **Azure DevOps** connected with Microsoft can always be told to send: it acts as whoever connected it, so it can change what they can. An Azure DevOps token needs **Work Items: Read & write**.

### Which values are sent

Values the tracker would refuse are not sent. The story shows why instead, and keeps its estimate.

- **Linear** only stores values on the team's estimate scale. OpenSCRUM reads the issue's team settings first. A card that is not on the scale, such as 21 on a team that estimates 0 to 8, or a T-shirt size on a team that uses numbers, is not sent. On a team that estimates in T-shirt sizes, the sizes XS, S, M, L and XL (and XXL and XXXL if the team uses extended sizes) are sent as the numbers Linear stores them as. A team that has estimates turned off cannot receive them.
- **Jira** story points are numbers, so a card such as M or ? is not sent. ½ is sent as 0.5.
- **GitHub** takes any card as a label. A project's number field takes numbers only, as Jira's story points do.
- **Azure DevOps** fields are numbers, so a card such as M or ? is not sent. ½ is sent as 0.5.

### GitHub estimates {#github-estimates}

GitHub issues have no estimate of their own, so an owner or admin chooses where it goes, under **Where estimates go in GitHub** in the **GitHub** box (shown once sending is on):

- **An "estimate: N" label on the issue**, as at first. The issue gets a label such as `estimate: 5`, in place of any `estimate:` label it had. The label is made in the repository the first time a value needs it. These labels belong to the estimate: they are not shown among a story's labels, and editing the labels never removes them.
- **A project and its number field**, such as **Roadmap: Points**. OpenSCRUM lists the number fields of the open projects (Projects) of the accounts that own the connected repositories. The estimate is written to that field, and the issue is added to the project if it is not in it yet. This needs the connection to have read and write access to projects, and only an organisation's projects can be used: GitHub does not let the app or a fine-grained token reach a personal account's.

### Azure DevOps estimates {#azure-devops-estimates}

Where a work item keeps its estimate depends on its project's **process**, which OpenSCRUM reads from the project:

| Process | Field |
|---|---|
| Agile | **Story Points** (`Microsoft.VSTS.Scheduling.StoryPoints`) |
| Scrum | **Effort** (`Microsoft.VSTS.Scheduling.Effort`) |
| CMMI | **Size** (`Microsoft.VSTS.Scheduling.Size`) |
| Basic | **Effort** (`Microsoft.VSTS.Scheduling.Effort`) |

A process inherited from one of those keeps the estimate where its parent does. If your process keeps it somewhere else, such as a custom field, an owner or admin chooses that field under **Where estimates go in Azure DevOps** in the **Azure DevOps** box (shown once sending is on). The organisation's number fields are offered, and the one chosen is used for every project. Connecting another organisation goes back to the process's own field.

A work item whose type has no such field, such as a **Task** in an Agile project, is not sent to: the story says so.

### Seeing what was sent

In a session's list of stories, an imported story with an estimate shows **Estimate sent to Jira**, **Estimate not sent to Jira yet**, or **Not sent to Jira:** followed by what the tracker said. A failed send never loses the estimate: it stays on the story in OpenSCRUM. Common reasons are:

| Message | What to do |
|---|---|
| Jira would not let OpenSCRUM change the issue. | The token has been revoked, or its account cannot edit that issue. Use a token that can edit issues, or connect again. |
| WEB-12 no longer exists in Jira, or this connection cannot see it. | The issue was deleted or moved out of the connection's reach. |
| WEB-12 has no story points field that can be edited. | Add the story points field to the project's edit screen in Jira. |
| The Linear team … accepts 0, 1, 2, 3, 5, 8 as an estimate, so 21 cannot be stored. | Choose a card the team's scale accepts, or change the team's estimate settings in Linear, then send again. |
| #123 is a Task, which has no Story Points in Azure DevOps. | Estimate the work item's story or backlog item instead, or [choose a field](#azure-devops-estimates) the type has. |
| OpenSCRUM cannot tell which field holds estimates in the process of … | The project's process is not one of Azure DevOps' own, or made from one. [Choose the field](#azure-devops-estimates). |

Choose **Send to Jira** (or **Linear**) again after fixing the cause. The button is shown while any estimate has not been sent, failed ones included, and only sends those. Saving a new estimate for a story clears its status, and it is sent again.

Who can send follows who can save estimates. In a [hosted session](./planning-poker#facilitating-a-session), only the host can choose **Send to Jira**; everyone else does not see it.

## Sending story changes {#sending-story-changes}

In [planning poker](./planning-poker#the-story-s-details) and [refinement](./refinement#the-story-being-discussed), an imported story's title, description and labels can be changed during the meeting, from the story's **⋯** menu. The changes stay in OpenSCRUM until someone sends them: nothing is sent on its own.

A story with changes waiting says so under its details, such as **Not sent to Jira: title and labels**. To send them, choose **Review and send** there, or **Send to Jira** (or **Linear**) in the story's **⋯** menu. You see what will be sent, field by field, before anything is written. After a send, the story says **Sent to Jira** and when.

### What is sent

Only what changed since the story was imported, refreshed or last sent. Sending again with nothing changed writes nothing.

| In OpenSCRUM | In the tracker |
|---|---|
| Title | The issue's title (Jira's summary). |
| Description | The issue's description. Jira Cloud gets Atlassian's rich text, Jira Data Center wiki markup, Linear and GitHub Markdown, and Azure DevOps HTML. Parts of the description that nobody changed are sent back exactly as they were, so Jira attachments, and mentions, images and colours in an Azure DevOps description, are kept. Azure DevOps has no checklist, so acceptance criteria are written as ☐ and ☑ items, which are read back as a checklist. |
| Labels | Labels added in the meeting are added to the issue, and those taken off are removed. In Jira any label can be typed, with the site's labels suggested, and in Azure DevOps any tag, with the project's tags suggested. In Linear only the labels the issue's team can use are offered, and in GitHub only the repository's: OpenSCRUM never creates Linear or GitHub labels. |
| Acceptance criteria (refinement only) | A section of the description: an **Acceptance criteria** heading and a checklist, with settled criteria ticked. Sending again replaces that section and leaves the rest of the description alone. A meeting with no criteria leaves a section another meeting wrote as it is. |
| Notes and decisions (refinement only) | A comment on the issue, starting **Refinement notes:** and the meeting's name. Each meeting has one comment per story, which is updated in place when the notes are sent again. If someone deleted it in the tracker, a new one is posted. |

Status, assignee, type and estimate are not sent this way. Estimates have [their own setting](#sending-agreed-estimates).

### When the issue changed in the tracker {#conflicts}

Before writing anything, OpenSCRUM reads the issue again. If it has changed in the tracker since the story was last read (its title, description or labels, or anything else that moved its last-updated time, such as its status), nothing is written. The story says what changed instead, such as "WEB-12 has changed in Jira since it was last read here: its title."

Choose **Refresh from Jira** (or **Linear**). What changed in the tracker comes into the story; your changes to anything else are kept, and still waiting to be sent. Check the story, then send again. Nothing you send can write over a change made in the tracker.

### Who can send

- Anyone who can change the story can change its title, description and labels. In a [hosted planning session](./planning-poker#facilitating-a-session), only the host can change a story's title.
- In a hosted meeting, only the host can send or create issues. Everyone else still sees what is waiting, but not the **Send** or **Create** actions.
- The connection needs write access, as for [estimates](#what-access-is-needed). On a connection without it, the actions are not shown.

### When a send fails

The story shows what went wrong under its details, and keeps your changes. Common reasons are:

| Message | What to do |
|---|---|
| WEB-12 has changed in Jira since it was last read here: its title. | Someone changed the issue in the tracker. Choose **Refresh from Jira**, check the story, then send again. |
| WEB-12 was last read from Jira before changes could be sent back. | The story was imported before sending was possible. Refresh it, then send again. |
| Jira would not let OpenSCRUM change the issue. | The token has been revoked, or its account cannot edit that issue. Use a token that can edit issues, or connect again. |
| WEB-12 no longer exists in Jira, or this connection cannot see it. | The issue was deleted or moved out of the connection's reach. |

## Creating issues from stories {#creating-issues}

A story typed into planning poker or refinement can be created as an issue. Choose **⋯** on the story, then **Create in Jira** (or **Linear**, **GitHub** or **Azure DevOps**), and choose where it goes: a **Jira project and issue type**, a **Linear team**, a **GitHub repository**, or an **Azure DevOps project or team**. If more than one tracker is connected with write access, choose the tracker first. The choice starts at the [meeting's team's default](#team-defaults), or else the organisation's place for action items.

In Azure DevOps the work item is of the process's backlog type: a **User Story** (Agile), **Product Backlog Item** (Scrum), **Requirement** (CMMI) or **Issue** (Basic). Created in a team, it goes in the team's default area path.

- The issue gets the story's title, description and labels. In refinement it also gets the acceptance criteria, as a checklist section of the description, and the notes, as a comment.
- The story is then linked to the new issue, as if it had been imported: it shows the issue's key and link, can be refreshed, and its estimate can be [sent](#sending-agreed-estimates).
- Each story is created once. Two people choosing **Create issue** at once create one issue.

### A Split's new stories

After a refinement story is [split](./refinement#decide-the-outcome), **Create 2 new stories in Jira** (or Linear) appears under the new stories' titles. Choose where they go, as above, and each title that has no issue yet becomes one. If the story that was split is in a tracker, each new issue says it was split from it, with a link. Each new story shows its issue's key once it is created, or why it could not be. Choosing the action again only creates those that have no issue yet.

The new issues are not added to the meeting. Import them to discuss them.

## Sending retrospective action items {#sending-action-items}

On a connection that can create issues, each [retrospective](./retrospectives#sending-action-items) action item has a **Send to Jira** (or **Send to Linear**) button, and the retrospective has **Send all open**. Unlike estimates there is nothing to turn on: if the connection has write access, the buttons are there, and if it does not, they are not shown and nothing says so.

### What is created

- The issue's **title** is the action item's text.
- Its **description** says it came from the retrospective, with a link back to it (your server's [`PUBLIC_URL`](/self-hosting/configuration#public-url)).
- It is **assigned** to the action item's owner if they have an account in the tracker with the same email address as in OpenSCRUM. OpenSCRUM looks the person up in the tracker; if there is no match, or the tracker hides the address, the issue is left unassigned and nothing is reported. GitHub only finds an address its owner has made public, and only assigns someone who can be given issues in the repository.
- **Where it goes** is chosen the first time anyone sends, and kept for the organisation, per tracker: a **Linear team**, a **GitHub repository**, an **Azure DevOps project or team**, or a **Jira project and issue type** (sub-task types are not offered). Anyone in the organisation can change it from the retrospective. Jira Cloud, Jira Data Center, Linear, GitHub and Azure DevOps all work this way.
- In Azure DevOps it is a **Task**, in the team's default area path when it goes to a team.

### Sent once

Once sent, the action item shows the issue's key as a link and cannot be sent again. Two people pressing the button at once create one issue. If a send fails, nothing is created, the action item says why, and it can be sent again.

### What access is needed

- **A token** needs to belong to an account that can create issues in the chosen project or team. A read-only token imports fine, but every send fails and says so on the action item.
- **A connection made with OAuth** needs write access, as for estimates: [connect again with write access](#what-access-is-needed) to get the buttons. Jira's write access also asks to read users, to match owners by email address. A Jira connection made with write access before action items could be sent does not have that, so owners are not matched until you connect it again; issues are still created, unassigned.

### When a send fails

The action item shows what the tracker said. Common reasons are:

| Message | What to do |
|---|---|
| Jira would not create the issue: customfield_10011: Epic Name is required. | The issue type needs a field Jira has no default for. Give the field a default in Jira, take it off the create screen, or choose another issue type. |
| Jira would not create the issue: project: Specify a valid project ID or key. | The project was deleted or the connection cannot see it. Choose another destination. |
| Jira does not let this connection create issues in that project. | The account does not have permission to create issues there. |
| Linear would not create the issue: Entity not found: Team | The team was deleted or the connection cannot see it. Choose another destination. |
| Linear does not let this connection create issues. | The API key is read-only, or the connection was made without write access. |
| GitHub does not let this connection create issues in acme/web. | The token, or the app, has no write access to that repository's issues. |
| acme/web has no label "…". | Only the repository's own labels can be given. Add the label in GitHub, or take it off the story. |
| Azure DevOps does not let this connection create work items there. | The account it was connected with cannot edit work items in that project, or the token has no Work Items (Read & write) scope. |

## Publishing summaries to Confluence {#confluence}

A Jira Cloud connection also reaches Confluence Cloud on the same Atlassian site, so that any meeting's summary can be [published as a Confluence page](./exports#confluence), and publishing it again updates that page. Nothing is published unless someone chooses **Publish to Confluence** on a summary.

Confluence is used with the account Jira was connected with: only the spaces it may add pages to are offered, and only pages it may edit are updated. As with Jira, choose that account with care: everyone in the organisation publishes as it.

- **Connected with an API token:** publishing works if the token's account uses Confluence on the site. An Atlassian API token reaches every product of its account, so there is nothing more to set up.
- **Connected with Connect with Jira (OAuth):** the connection needs write access and the Confluence scopes below.
- **Jira Data Center:** Confluence Data Center is not supported.

### The Confluence scopes {#confluence-scopes}

When an owner or admin connects Jira Cloud with OAuth and write access, OpenSCRUM asks Atlassian for three Confluence scopes as well as Jira's:

| Scope | What it is for |
|---|---|
| `read:space:confluence` | Listing the spaces, and checking which ones the account may add pages to. |
| `read:page:confluence` | Listing a space's pages, to choose where a summary goes, and reading the page a summary was published to, to update it. |
| `write:page:confluence` | Creating the page, and updating it. |

Atlassian shows them on its consent screen next to the Jira ones. A connection for reading only asks for none of them.

### Connecting again for Confluence {#confluence-reconnect}

A Jira connection made with OAuth before publishing to Confluence was possible was not given the Confluence scopes, and Atlassian only grants new scopes when someone agrees to them. Such a connection has to be connected again once:

- On any summary, an owner or admin chooses **Export**, then **Connect Jira again to publish to Confluence**. Atlassian asks them to agree, and they come back to **Settings**, connected. The connection keeps its settings.
- Or, in **Settings**, a connection without write access shows **Connect again to send estimates**, which now asks for the Confluence scopes too.

Until then, owners and admins see that item in the menu, and other members do not see Confluence at all. OpenSCRUM checks the scopes with Atlassian, so a connection that was given them can publish straight away.

If Atlassian stops accepting the connection, because someone took OpenSCRUM's access back under **Connected apps** in their Atlassian account or the connection expired, publishing says that an owner or admin needs to connect Jira again, in the same way.

If you run OpenSCRUM yourself, your Atlassian app needs the Confluence scopes too: see [Jira Cloud](/self-hosting/configuration#connect-with-jira) in the configuration.

## Team defaults {#team-defaults}

A [team](./accounts-and-organisations#team-settings) can choose its own place in each connected tracker. Teams share the organisation's connection; only where in it they work is their own. Owners, admins and the team's admins choose it under **Team → Teams → Team settings → Issue trackers**:

- **Linear:** which Linear team.
- **Jira:** which project, and the issue type for action items (offered when the connection can create issues).
- **GitHub:** which repository.
- **Azure DevOps:** which project, or which team of a project. A team narrows everything to its area paths and its iterations.
- **GitLab:** which project.

It is used in five places:

- The **import picker** opens on it, in planning poker and refinement meetings that belong to the team.
- **Retrospective action items** of the team's retrospectives are sent there. For Jira the team needs to have chosen an issue type too; without one, action items go to the organisation's destination.
- **Creating issues** from the team's planning and refinement stories, and from a Split's new stories, [starts there](#creating-issues), with the same rule for Jira's issue type.
- The team's **[stand-ups](./standups)** only show the issues in progress there: in its Linear team, Jira project, GitHub repository, or Azure DevOps project or team.
- The team's **[capacity plans](./capacity)** read their sprints from there.

A team that has not chosen uses what the organisation has: the import picker opens on the first project, action items go to [the place chosen for the organisation](#sending-action-items), a stand-up asks about everything the connection can see, and a capacity plan's dates and velocity are typed in. Choosing **Use the organisation's default** takes a team's choice back.

If the Linear team, Jira project, GitHub repository or Azure DevOps project or team a team chose is later deleted, or the connection can no longer see it, nothing breaks. The import picker says so and opens on the first one, sending action items uses the organisation's destination, and the team's settings say that the choice no longer exists, until someone chooses another.

## Requirements for self-hosting

The OpenSCRUM server contacts the trackers directly, so it needs outbound HTTPS access to your Jira site (`*.atlassian.net`, or your own Jira Data Center server), to `api.linear.app`, to `api.github.com`, to `dev.azure.com`, and to `gitlab.com` (or your own self-managed GitLab server). Connecting with OAuth also uses `linear.app`, `auth.atlassian.com`, `api.atlassian.com`, `github.com`, and for Azure DevOps `login.microsoftonline.com` and `app.vssps.visualstudio.com`, and needs an [OAuth app registered with each tracker](/self-hosting/configuration#connect-with-linear-and-jira), for GitHub a [GitHub App](/self-hosting/configuration#connect-with-github), for Azure DevOps the [Microsoft sign-in app given access to it](/self-hosting/configuration#connect-with-azure-devops), and for GitLab a [GitLab OAuth application](/self-hosting/configuration#connect-with-gitlab). A Jira Data Center or self-managed GitLab server whose certificate comes from a private certificate authority also needs that authority added: see [Network access and private certificate authorities](/self-hosting/configuration#network-access).

Stored tokens are encrypted with a key derived from [`AUTH_SECRET`](/self-hosting/configuration#auth-secret). If you change `AUTH_SECRET`, the stored tokens (pasted or from OAuth) can no longer be read and each tracker must be connected again.

## Not available yet

- Keeping a retrospective action item and its issue in step after it was sent (ticking one off does not close the other).
- Sending a story's changes as they are made: they are only ever sent on request, one story at a time.
- Creating Linear labels: only the labels a Linear team already has can be given to its issues.
- A personal connection for each person, so that imports follow their own access.
- GitHub Enterprise Server: only github.com is supported.
- Azure DevOps Server (on your own servers): only Azure DevOps Services is supported.
- Publishing summaries to Confluence Data Center: only Confluence Cloud, on the connected Jira Cloud site, is supported.
- A team's own field for Azure DevOps estimates: the field chosen is the organisation's, for every project.
- Azure DevOps' own team capacity (each person's capacity and days off): a plan's days away are entered in OpenSCRUM.
- Connecting Azure DevOps with Microsoft as a guest from another Entra tenant: use a personal access token.
- Trackers other than Jira, Linear, GitHub, Azure DevOps and GitLab.
