# Jira & Confluence

OpenSCRUM connects to **Jira Cloud** (`*.atlassian.net`) and **Jira Data Center** (self-hosted Jira) so your team can import issues, send agreed story points, update descriptions, create new issues and send retrospective action items. A Jira Cloud connection can also publish meeting summaries to **Confluence Cloud**.

::: tip New to trackers in OpenSCRUM?
See [Issue trackers overview](../issue-trackers) for how shared connections, importing, sending story changes, creating issues and team defaults work across all trackers.
:::

## Connect Jira Cloud

On the hosted service, Jira always connects to Jira Cloud. On a self-hosted install, choose **Jira Cloud** in **Settings → Issue trackers → Jira**.

### Option A: Connect with Jira (OAuth) {#connect-with-oauth}

Where the server operator has [configured a Jira OAuth app](/self-hosting/external-apps#connect-with-jira), the **Jira** box shows a **Connect with Jira** button:

1. Choose **Connect with Jira**, sign in to Atlassian and approve access.
2. If your account belongs to more than one Jira Cloud site, choose which site to connect.
3. You return to **Settings** showing **Connected**.

OAuth starts with read-only access (`read:jira-work`). To send estimates, edit issues, create action items or publish to Confluence, choose **Connect again to send estimates** once connected — OpenSCRUM then requests `write:jira-work`, `read:jira-user` and the [Confluence scopes](#confluence-scopes). OpenSCRUM renews tokens automatically and stores them encrypted at rest.

### Option B: Connect with an API token

1. Create an API token in your [Atlassian account settings](https://id.atlassian.com/manage-profile/security/api-tokens).
2. In OpenSCRUM, go to **Settings → Issue trackers → Jira** and enter:
   - **Jira address** — e.g. `yourcompany.atlassian.net` (any URL from your Jira site works).
   - **Your Jira email address** — the email of the Atlassian account that created the token.
   - **API token** — the token from step 1.
3. Choose **Connect Jira**.

## Connect Jira Data Center {#jira-data-center}

Jira Data Center is available on self-hosted OpenSCRUM installs (`MULTI_TENANT=false`) and always connects with a personal access token (never OAuth).

1. In Jira, open your profile, choose **Personal Access Tokens**, and create a token. Read-only access is enough to import; to send estimates or changes, the token's user must also be able to edit issues.
2. In OpenSCRUM, go to **Settings → Issue trackers → Jira**, choose **Jira Data Center** as the **Jira edition**, and enter:
   - **Jira address** — e.g. `https://jira.yourcompany.com` (include any context path such as `https://intranet.example.com/jira`). HTTPS is required.
   - **Personal access token** — sent as a Bearer token (no email address needed).
3. Choose **Connect Jira**.

Jira Data Center uses Jira's REST API v2. Descriptions written in Jira wiki markup are displayed as plain text (headings drop their `h2.` prefix and links show their URLs; inline markup such as `*bold*` stays as typed).

::: details Troubleshooting Jira Data Center connection errors
| Message | What to check |
|---|---|
| Jira did not accept the personal access token. | The token is wrong, expired or revoked. Create a new one. |
| Jira has nothing at that address. | Check the base URL and context path (for example `/jira`). |
| Could not trust the certificate of the Jira server. | The server uses a private CA, self-signed or expired certificate. See [private certificate authorities](/self-hosting/configuration#network-access). OpenSCRUM never disables TLS verification. |
| Could not find a server at that Jira address. | The hostname cannot be resolved from the OpenSCRUM server. |
| Could not reach Jira. | The server is down, or OpenSCRUM has no network route or firewall access to it. |
:::

## How Jira maps to OpenSCRUM

| In OpenSCRUM | In Jira |
|---|---|
| Project | A Jira project (up to the first 100 the connected account can see). |
| Filters | Title/key/number, **Sprint** (from the project's scrum boards; **Backlog (no sprint)** includes unfinished carryover issues), **Status** (excluding Done category) and custom **JQL**. |
| Description | Rich text on Jira Cloud; wiki markup on Jira Data Center. Unchanged blocks (such as Jira attachments) are preserved when sending edits back. |
| Labels | Free-text labels with suggestions from your Jira site. |
| Estimate | **Story point estimate** (team-managed projects) or your custom **Story Points** field (company-managed projects), detected automatically from the issue's edit metadata. Numbers only (`½` is sent as `0.5`; non-numeric cards like `M` or `?` are skipped). |
| Notes (refinement) | A comment on the issue (`Refinement notes: …`), updated in place on subsequent sends. |
| Action items | Created in your chosen project and issue type (sub-tasks excluded) and assigned by matching email address. |

::: tip Custom JQL in the import picker
Any JQL you enter (such as `labels = checkout` or `assignee = currentUser()`) is wrapped in parentheses alongside the project filter so it only narrows results inside the chosen project. `ORDER BY` clauses are ignored so results always appear most recently updated first.
:::

## Publishing summaries to Confluence {#confluence}

A Jira Cloud connection also reaches **Confluence Cloud** on the same Atlassian site so any meeting summary can be [published as a Confluence page](../exports#confluence). Publishing again updates the same page in place.

Confluence uses the same connected Atlassian account: only spaces that account may add pages to are offered, and only pages it may edit can be updated.

- **API token connection:** works automatically if the account has Confluence access on the site.
- **OAuth connection:** requires write access and the Confluence scopes below.
- **Jira Data Center:** Confluence Data Center is not supported.

### Confluence OAuth scopes {#confluence-scopes}

When connecting Jira Cloud with OAuth and write access, OpenSCRUM requests three Confluence scopes alongside Jira's:

| Scope | Purpose |
|---|---|
| `read:space:confluence` | List spaces and check which ones the account can add pages to. |
| `read:page:confluence` | List parent pages and read previously published summary pages to update them. |
| `write:page:confluence` | Create and update summary pages. |

### Connecting again for Confluence {#confluence-reconnect}

If your Jira Cloud OAuth connection was created before Confluence publishing existed (or before write access was granted), an owner or admin needs to authorise the new scopes once:

- On any summary, choose **Export → Connect Jira again to publish to Confluence**; or
- In **Settings → Issue trackers → Jira**, choose **Connect again to send estimates** (which also requests the Confluence scopes).

Your existing Jira settings are preserved. If you self-host OpenSCRUM, ensure your Atlassian OAuth app has the three Confluence scopes enabled in the [Atlassian developer console](/self-hosting/external-apps#connect-with-jira).

## Disconnecting

Disconnecting removes the connection from OpenSCRUM while keeping already-imported stories and their links. Atlassian does not let an app revoke its own OAuth grant, so to fully revoke access remove OpenSCRUM under **Connected apps** in your Atlassian account.
