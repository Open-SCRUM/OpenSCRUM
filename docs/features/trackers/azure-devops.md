# Azure DevOps Services

OpenSCRUM connects to **Azure DevOps Services** (`dev.azure.com` and legacy `*.visualstudio.com` addresses) to import work items, send agreed estimates, update descriptions and tags, create backlog items and tasks, surface in-progress items in stand-ups and plan team iterations.

::: tip Scope & availability
**Azure DevOps Server** (on-premises) is not supported yet. See [Issue trackers overview](../issue-trackers) for shared workflows across all trackers.
:::

## Admin scope check

A connection targets either an entire Azure DevOps **organisation** or a single **project**, verified against Azure DevOps every time someone connects:

- **All projects:** requires a **Project Collection Administrator** ("Edit instance-level information").
- **One project:** requires a **Project Administrator** of that project ("Edit project-level information"). The connection is strictly restricted to that project.

Regular contributors cannot connect an organisation or project on everyone's behalf.

## Connect Azure DevOps

### Option A: Connect with Azure DevOps (Microsoft Entra ID) {#connect-with-azure-devops}

Where the server operator has [enabled Azure DevOps on the Microsoft sign-in app](/self-hosting/external-apps#connect-with-azure-devops), the **Azure DevOps** box in **Settings → Issue trackers** shows **Connect with Azure DevOps**:

1. Choose **Connect with Azure DevOps** and sign in with your Microsoft work or school account (must belong to the Entra tenant backing the Azure DevOps organisation; cross-tenant guests should use a PAT).
2. Back in **Settings**, pick the **Azure DevOps organisation** and **What to connect** (**Every project** or a single project you administer).
3. Choose **Connect Azure DevOps**.

Because the connection acts as you, it can send estimates right away with no separate write-consent step. OpenSCRUM refreshes tokens automatically; if consent is revoked or unused for 90 days, disconnect and connect again. Switching to a different organisation clears any saved custom estimate field and action-item destination.

### Option B: Connect with a personal access token {#azure-devops-token}

1. In Azure DevOps, open **User settings → Personal access tokens → New Token** for your organisation with scopes:
   - **Work Items: Read & write** (read-only is enough to import, but cannot send estimates or edits)
   - **Project and Team: Read**
   - **Security: Manage** (used only to verify admin permissions; OpenSCRUM never modifies permissions)
2. In OpenSCRUM, go to **Settings → Issue trackers → Azure DevOps**, enter the **Organisation** name or URL, paste the token, and optionally enter a **Project** name to scope the connection to one project.
3. Choose **Connect Azure DevOps**.

PATs expire at most one year after creation; generate a new token and reconnect before expiry.

## Where estimates go in Azure DevOps {#azure-devops-estimates}

By default OpenSCRUM detects each project's **process** and writes numeric estimates (`½` as `0.5`; non-numeric cards are skipped) to its standard field:

| Process | Default estimate field |
|---|---|
| Agile | **Story Points** (`Microsoft.VSTS.Scheduling.StoryPoints`) |
| Scrum | **Effort** (`Microsoft.VSTS.Scheduling.Effort`) |
| CMMI | **Size** (`Microsoft.VSTS.Scheduling.Size`) |
| Basic | **Effort** (`Microsoft.VSTS.Scheduling.Effort`) |

Inherited processes use their parent process's field. If you use a custom field, an owner or admin can select any numeric field in the organisation under **Where estimates go in Azure DevOps** (shown once sending estimates is enabled); that override applies across all projects in the organisation. Work item types that lack the field (such as a **Task** in Agile) are skipped and reported on the story.

## How Azure DevOps maps to OpenSCRUM {#azure-devops-mapping}

| In OpenSCRUM | In Azure DevOps |
|---|---|
| Project or team | A **project**, or a **team** inside a project (e.g. `Fabrikam / Web`). Choosing a team scopes imports, stand-ups, iterations and new work items to that team's area paths and iterations. |
| Story key | Work item number, e.g. `#123`, linking directly to Azure DevOps. |
| Importable items | Backlog items (**User Story**, **Product Backlog Item**, **Requirement** or **Issue**) and **Bugs** not in Completed or Removed states. With custom **WIQL**, any work item type can be imported. |
| Filters | Title/key/number, **Iteration** (current, next, or **Backlog**), **Area path**, **Status** and custom **WIQL** (paste conditions or a full WIQL query; results are still verified to belong to the chosen project). |
| Description | **Description**, or **Repro Steps** for Agile/Scrum/CMMI Bugs (falls back to Description if Repro Steps is empty). HTML is converted to Markdown for display and back to HTML on send, preserving unchanged rich blocks such as images and mentions. |
| Acceptance criteria | Written as `☐` / `☑` items (Azure DevOps lacks Markdown checklists) and read back as a checklist. |
| Labels | **Tags** (free text; new tags are created automatically). |
| Assignee & person matching | **Assigned To**, matched by email address. |
| Notes (refinement) | A comment on the work item (`Refinement notes: …`), updated in place. |
| New stories / Action items | New stories use the process's backlog type (**User Story**, **PBI**, **Requirement** or **Issue**); retrospective action items are created as **Tasks** in the team's default area path. |

### Stand-ups and capacity planning

- **[Daily stand-ups](../standups):** a person's **issues in progress** are work items assigned to them (including Tasks) whose state is in the **In Progress** category (e.g. Active, Committed, Doing). A [team default](../issue-trackers#team-defaults) scopes this to that project or team's area paths; without one, the first 20 visible projects are queried.
- **[Capacity planning](../capacity#azure-devops-iterations):** reads the Azure DevOps team's iterations and calculates velocity from completed backlog items in the last three past iterations. Days away are entered in OpenSCRUM.

## Disconnecting

Disconnecting removes the connection from OpenSCRUM while keeping already-imported stories. Microsoft does not let apps revoke their own Entra consent, so to fully revoke access remove OpenSCRUM under **Apps** at `myapps.microsoft.com`.
