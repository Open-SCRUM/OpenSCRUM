# Accounts and organisations

Everyone who uses OpenSCRUM has an **account**, and does their work inside an **organisation** — the team or company using OpenSCRUM. Everything created in OpenSCRUM belongs to an organisation and is only visible to its members.

## Signing in

Signing in starts with your email address. Enter it and choose **Continue**:

- If your organisation has [connected its Microsoft Entra ID or Google Workspace](#signing-in-through-your-organisation) and your address is at one of its domains, you go straight to Microsoft or Google to sign in.
- Otherwise you enter your password.

If the installation has [set it up](/self-hosting/external-apps#sign-in-providers), you can also sign in with a Microsoft work or school account, a Google account, or your organisation's OpenID Connect (OIDC) single sign-on provider. If an administrator has [disabled email and password sign-in](/self-hosting/external-apps#disable-password-sign-in), the sign-in page shows only the configured SSO options.

### Signing in with Microsoft, Google or OpenID Connect (OIDC)

Choose **Continue with Microsoft**, **Continue with Google**, or your installation's **Continue with …** OIDC button on the sign-in page and sign in there. You come back to OpenSCRUM signed in.

- **Microsoft and Google:**
  - **If you already have an account** with the same email address, signing in with Microsoft or Google signs you in to it, and your password keeps working too. This only happens when both OpenSCRUM and the provider have verified the address (or on a self-hosted install without email once the provider verifies it).
  - **If you do not have an account yet**, choose **Continue with Microsoft** or **Continue with Google** on the **Create an account** page instead. The same rules apply as for creating an account with a password: on a self-hosted installation, only the first person can do this, and everyone else needs an [invitation](#inviting-people). Invited people create their account with a password, unless their address is at a domain their organisation has [connected](#signing-in-through-your-organisation) or email and password sign-in is disabled.
- **OpenID Connect (OIDC):**
  - When your identity provider (such as Keycloak, Authentik or Okta) confirms your email address (`email_verified: true`) and your domain is allowed, OpenSCRUM automatically links to an existing account with that address or creates one for you.
  - Joining an organisation on a self-hosted installation still requires an [invitation](#inviting-people).

### Confirming your email address

If the installation has [email set up](/self-hosting/configuration#email), a new account has to confirm its email address before it can be used:

1. After you create your account, OpenSCRUM sends you an email with a link.
2. Open the link within one hour. It confirms your address and signs you in.

If the link has expired, or the email never arrived, sign in with your email and password and OpenSCRUM sends you a new one.

Without email set up, there is nothing to confirm and you are signed in straight away.

### Choosing a password {#choosing-a-password}

A password you choose, when you create your account or reset your password, is 12 to 128 characters long. OpenSCRUM also refuses one that has appeared in a known data breach, because those are the first that attackers try. The hosted service always checks; a self-hosted installation does unless its administrator has [turned the check off](/self-hosting/configuration#password-breach-check). Your password never leaves OpenSCRUM for this: only the first 5 characters of a fingerprint of it (its SHA-1 hash) go to [Have I Been Pwned](https://haveibeenpwned.com/Passwords), which cannot tell from them what the password is.

A password you chose before these rules keeps working until you change it.

### Forgotten passwords

If the installation has [email set up](/self-hosting/configuration#email), choose **Forgot your password?** on the sign-in page and enter your email address. OpenSCRUM emails you a link to choose a new password. The link works for one hour and only once. Changing your password this way signs you out on every other device.

Without email set up, ask an instance administrator for a reset link instead. It is the same kind of link: it works for one hour and only once, and changing your password with it signs you out on every other device.

#### Making a reset link for someone

An [instance administrator](/self-hosting/configuration#instance-admin-emails) (on a self-hosted installation, an owner of the organisation) can make a reset link for any account, whether or not the installation sends email:

1. Open [**Instance settings**](/self-hosting/configuration#setting-things-up-in-the-app) and find **Password reset links**.
2. Search for the account by its email address, or part of it.
3. Choose **Create reset link** beside the account, then **Copy**, and pass the link on yourself.

The link is shown only once, so copy it before leaving the page. Making a new link for an account stops its earlier reset links from working. The server's log records which administrator made a link for which account, never the link itself.

Whoever opens the link can choose the account's password, so send it only to the person it is for, by a channel you trust.

#### When no administrator can sign in

If nobody who could make a link can sign in, for example because the only owner has forgotten their password, make one on the server. With Docker Compose, in the folder with `docker-compose.yml`:

```bash
docker compose exec app node apps/server/src/reset-password-cli.ts owner@example.com
```

Without Docker, run `pnpm --filter @openscrum/server reset-password owner@example.com` from the OpenSCRUM folder. It reads the same `.env` as the server. It prints a link starting with your [`PUBLIC_URL`](/self-hosting/configuration#public-url). Open it to choose a new password. Like any other reset link, it works for one hour and only once, and stops the account's earlier reset links from working.

## Signing in through your organisation

Owners and admins can connect the organisation's **Microsoft Entra ID** or **Google Workspace**, so that everyone with an address at its domains signs in through it. The installation has to offer that provider [first](/self-hosting/external-apps#sign-in-providers).

To connect one, go to **Settings**, find **Sign-in**, and choose **Connect Microsoft Entra ID** or **Connect Google Workspace**. You are sent to Microsoft or Google to sign in, and back to Settings afterwards.

- You must sign in there as an **administrator** of the tenant or Workspace: in Microsoft Entra ID, a Global Administrator, Privileged Role Administrator, Application Administrator or Cloud Application Administrator; in Google Workspace, an administrator who can see its domains. Microsoft asks you to consent to OpenSCRUM reading your roles.
- OpenSCRUM claims the domains that the tenant or Workspace has **verified** with Microsoft or Google, and lists them in **Settings**. A tenant, and each domain, can only be connected to one organisation.
- OpenSCRUM keeps no access to the tenant or Workspace after connecting.

Once it is connected:

- Everyone with an address at those domains signs in with Microsoft or Google. **Their passwords stop working**, including passwords set before it was connected. People who already have an account keep it: the first time they sign in with Microsoft or Google, they are signed in to it.
- Only sign-ins from your own tenant or Workspace count for those addresses. A Microsoft account in another tenant, or a Google account, with the same address cannot sign in to them.
- Nobody at those domains can create an account without an [invitation](#inviting-people), even where sign-up is otherwise open. Someone invited creates their account by signing in with Microsoft or Google from the invitation link.

### Importing people

Once it is connected, owners and admins can add people from the tenant or Workspace as members, without inviting them one by one:

1. On the **Team** page, under **Import people**, choose **Import from Microsoft Entra ID** or **Import from Google Workspace**.
2. Sign in at Microsoft or Google as an administrator of the same tenant or Workspace. Microsoft asks you to consent to OpenSCRUM reading its users.
3. Back on the **Team** page, OpenSCRUM lists everyone there with an address at your connected domains, apart from disabled or suspended accounts and guests from other organisations. People already in the organisation are ticked. Search to narrow the list, tick the people to add, and choose **Add**.

They join as **members** straight away. They have no password: they sign in with Microsoft or Google, which takes them straight into the organisation. Anyone who already had an OpenSCRUM account keeps it, and joins your organisation as well.

You have 30 minutes to choose, after which you need to fetch the list again. OpenSCRUM keeps no access to the tenant or Workspace afterwards, so importing people who arrive later means doing this again.

### Disconnecting

To undo it, choose **Disconnect** under **Sign-in** in **Settings**. People at those domains go back to signing in with a password. Anyone who has never set one, because they only ever signed in with Microsoft or Google, needs to reset it: with [email](/self-hosting/configuration#email), or with a [reset link from an instance administrator](#making-a-reset-link-for-someone).

## Setting up a new installation

On a freshly installed, self-hosted OpenSCRUM:

1. Open OpenSCRUM in your browser and choose **Create an account**.
2. Enter your name, email and a password.
3. Name your organisation.

You are now the **owner** of the organisation. From this point on, sign-up is closed: nobody else can create an account unless you invite them.

::: tip
Create the first account straight after installing. Until you do, anyone who can reach the address could create it instead.
:::

## Inviting people

Owners and admins can invite people from the **Team** page:

1. Under **Invite someone**, enter the person's email address and choose **Create invitation**. If the installation has [email set up](/self-hosting/configuration#email), the button is **Send invitation** instead, and OpenSCRUM emails them the link.
2. The invitation appears under **Waiting to be accepted**. To share the link yourself, for example in a chat message, choose **Copy link** next to it. This works whether or not the link was emailed.

If the email cannot be sent, OpenSCRUM tells you, and the invitation is still created: copy its link and send it yourself.

When they open the link, they choose a name and password and join your organisation as a **member**. If email is set up, they first [confirm their address](#confirming-your-email-address), and the link in that email brings them back to the invitation. If they already have an account, they can sign in and accept the invitation instead.

Things to know about invitation links:

- A link only works for the email address it was created for.
- A link expires after 48 hours and can only be used once.
- Anyone holding the link can use it to register that email address, so send it privately.

### Cancelling an invitation

Invitations that have not been used yet are listed on the **Team** page under **Waiting to be accepted**. Choose **Cancel** next to one to withdraw it — for example if you mistyped the address. Its link stops working immediately.

## Roles

Everyone in an organisation has one of three roles:

| Role | Can do |
|---|---|
| Owner | Everything an admin can. The person who created the organisation; cannot be removed or have their role changed. |
| Admin | Invite people, cancel invitations, change the roles of admins and members, and remove them. Also change the [accent colour](./appearance#accent-colour) and connect [Jira and Linear](./issue-trackers). |
| Member | Take part in the organisation. Can see who else is in it, but cannot manage people or invitations. |

## Guests

Someone can take part in a single meeting without an account, through its guest link: a [planning poker session](./planning-poker#guests), a [retrospective](./retrospectives#guests), a [refinement meeting](./refinement#guests) or a [health check](./health-checks#guests). A guest gives a name and nothing else. They are not members of the organisation: they do not appear in the list of people on the Team page, cannot be given a role, and can reach nothing but the one meeting. Their access ends after 24 hours, or sooner if the link expires, is replaced or is turned off, or the meeting is archived.

Owners and admins can turn guest links off for the whole organisation under **Settings → Guest links**, which switches off every meeting's link and removes every guest. This works the same on the self-hosted and the hosted service.

## Teams {#teams}

Larger organisations often run several SCRUM teams. Teams group an organisation's planning sessions, refinement meetings and retrospectives, so each team can find its own. An organisation that does not use teams sees nothing of this, and nothing changes for it.

Teams group meetings rather than locking them down by default: every member of the organisation can see and join every meeting unless a team makes its retrospectives or health checks **private to team members**. [Guests](#guests) still join a single meeting by its link.

### Private team meetings {#private-meetings}

For retrospectives and team health checks, a team can restrict a meeting so that only members of that team (and any guests invited by its guest link) can see or join it.

- **Per-team defaults:** owners, admins and the team's admins can enable **Make new retrospectives private to this team** or **Make new health checks private to this team** under **Team settings → Meeting privacy**.
- **Per meeting:** a team member starting a retrospective or health check for their team can tick or untick **Private to team members**. Once started, the creator, host, team admin, or an owner or admin who is in the team can switch privacy on or off from the meeting's **⋯** menu.
- **What stays private:** non-members — including organisation owners and admins who are not members of that team — do not see private meetings on **Home**, in meeting lists, in health-check history, in summaries or exports, on the team action list, in recurring series, or through the REST API and MCP server. Private meetings also do not emit organisation-wide webhook or Slack/Teams channel notifications.
- **Organisation-wide meetings:** a meeting with no team cannot be private; moving a private meeting to **Whole organisation** (or deleting its team) makes it visible to the organisation.

### Creating and managing teams

Owners and admins create teams under **Team → Teams**. A team has a name and, if you like, a short **key** such as `WEB`: 2 to 10 capital letters or digits, different for every team in the organisation. Owners and admins can rename a team, change its key and delete it. Deleting a team keeps its meetings: they become meetings of the whole organisation.

Open a team to see who is in it. A person can be in any number of teams. Owners and admins add people to any team and remove them. They can also make someone a **team admin**, who adds and removes the other members of their own team, but nothing else: a team admin cannot rename or delete the team, make or remove team admins, or change any other team. Someone who leaves the organisation, or deletes their account, leaves its teams too.

### Meetings and teams

When you start a planning session, refinement meeting or retrospective in an organisation with teams, you can choose a team or **Whole organisation**. The choice starts as the team you last started a meeting in, or your only team if you are in just one, so starting a meeting is still one step.

Each list of meetings shows the team of every meeting, by its key or its name, and can be filtered to **All teams**, **My teams** or one team. The filter is remembered for you in your browser. The **…** menu at the end of a meeting's row moves it to another team, or to the whole organisation; anyone who can rename a meeting can do this.

**Home**, the first page you see, is limited to your teams: it shows the meetings of the teams you are in, and those for the whole organisation, which belong to everyone. If you are in no team, it shows every meeting in the organisation. See [Home](./appearance#home).

A new retrospective shows the open action items of the previous retrospective **of the same team**. A retrospective for the whole organisation shows those of the previous one for the whole organisation.

### Team settings {#team-settings}

Every default is the organisation's, such as the [planning poker cards and retrospective board](#settings) it sets. A team can have its own instead. Owners, admins and a team's own admins see **Team settings** when they open a team under **Team → Teams**; other members see nothing of it, and the server refuses anyone else who tries.

Each setting is either **Use the organisation's default** or a value chosen for the team:

- **Planning poker cards:** the cards the team's new planning sessions start with.
- **Reference stories:** up to 3 benchmark stories per card value shown in a collapsible panel during the team's planning poker sessions. A team without its own inherits the organisation's.
- **Retrospective board:** the board the team's new retrospectives start with.
- **Votes per person:** how many votes each person has in the team's new retrospectives (the organisation's is 3).
- **Meeting privacy:** whether the team's new retrospectives and health checks start private to team members by default.
- **Issue trackers:** the Linear team or Jira project the team imports stories from and sends retrospective action items to. This is shown for the trackers the organisation has connected. See [issue trackers](./issue-trackers#team-defaults).

A setting left on the organisation's default follows it: when an owner or admin changes the organisation's cards, those teams get the new cards too. Choose **Use the organisation's default** again to take a team's own value back.

When you start a planning session or retrospective for a team, the start form shows the team's values, and you can still choose others for that one meeting. A meeting for the whole organisation uses the organisation's. Changing a team's settings **never changes meetings that already exist**: each meeting keeps what it started with.

## Managing members

Owners and admins manage people from the **Members** list on the **Team** page.

### Changing someone's role

Use the role menu next to a person's name to switch them between **Member** and **Admin**. The change takes effect straight away.

### Removing someone

Choose **Remove** next to a person's name, then **Remove** again when asked to confirm. They lose access to the organisation immediately, even if they are signed in at the time.

Removing someone does not delete their account. They can still sign in, but will see a message that they are not in an organisation. To let them back in, send them a new invitation.

### Limits

- You cannot change your own role or remove yourself.
- Nobody can remove an owner or change an owner's role, so an organisation always has an owner. To step down, hand ownership on first (below).

### Handing on ownership {#transferring-ownership}

An owner can make another member the owner: choose **Make owner** next to their name on the **Team** page and confirm. You become an admin and stay in the organisation. Only an owner can do this, and once you are no longer an owner you cannot undo it yourself.

## Organisation settings {#settings}

**Settings**, in the organisation menu (your organisation's name, top left), holds what belongs to the whole organisation. Owners and admins see all of it: the accent colour, the planning poker cards and retrospective board that new meetings start with, guest links, sign-in with Microsoft or Google, data retention, API tokens, webhooks, the [audit log](#audit-log), and the issue tracker connections. Other members see only the tracker connections that have been made.

It is a long page, so its sections are listed down the left on a wide screen, and a **Go to section** menu stays at the top of a phone or tablet. Both mark the section you are reading. Each section has a link of its own, such as `/settings#webhooks`, which opens the page at that section.

Your own preferences, your theme and your language, are on your [Account](#your-account) page instead.

## Audit log {#audit-log}

OpenSCRUM records an append-only audit log of key administrative and security events for every organisation. Only **owners** and **admins** can view or export it, under **Settings → Audit log** (or directly at `/settings/audit-log`).

Events recorded for an organisation:

- **Members and roles:** member invited, invitation cancelled, member removed, member role changed, and ownership transferred
- **Teams:** team created and team deleted
- **Integrations:** issue tracker connected or disconnected, webhook added or removed, and team chat channel connected or removed
- **Access and retention:** personal API token created or revoked, and data retention policy updated
- **Meetings:** planning poker session, refinement meeting, retrospective, health check, stand-up, sprint review or confidence vote deleted

The audit log can be filtered by **actor**, **event type** and **date range**, and exported as **CSV** (with spreadsheet formula-injection protection) or **JSON**.

To protect privacy and security, the audit log **never** records secret values, API tokens, webhook signing secrets, incoming chat webhook URLs, passwords, individual votes, or retrospective card authors. Deleting a user account does not remove past audit records, so the audit trail stays intact.

Organisations that want audit entries pruned automatically can set an optional retention window under **Settings → Keeping meetings** (see [Data retention](./data-retention#audit-log-retention)). Left unset, audit logs are kept indefinitely.

Instance-level changes (instance settings updates, instance webhooks and admin password reset links) are recorded separately in the [operator dashboard](/self-hosting/operator-dashboard#instance-audit-log).

## Your account {#your-account}

Everyone has an **Account** page, from the account menu at the top right. If you are not in any organisation, for example after leaving your last one, choose **Download your data or delete your account** on the page you see after signing in.

### Language and theme

Your preferences are at the top of the page. **Language** is the language OpenSCRUM is shown in, and the one emails to you are written in; it is saved on your account, so it follows you to other devices. **Your theme** is dark or light; it is remembered in the browser you chose it in. See [Dark and light themes](./appearance#dark-and-light-themes).

### Leaving an organisation

Choose **Leave** next to an organisation and confirm. You lose access straight away, but your account is kept, and someone there can invite you again. The last owner cannot leave: hand ownership on first.

### Downloading your data

**Download my data** gives you a JSON file with your account details, how you sign in (not your password), your memberships, your planning votes, your refinement answers, the retrospective cards you wrote, your votes on retrospective cards and your action items. Retrospective cards are written anonymously, so they are only in the file of the person who wrote them.

### Deleting your account

Choose **Delete my account** and confirm with your password. If you sign in with Microsoft or Google and have no password, you must have signed in within the last day; otherwise sign out, sign in again and try again.

Deleting your account removes your name, email address, sessions and sign-in methods, and any invitations sent to your address. It cannot be undone. What you contributed stays, so that your team's past results do not change, but it no longer names you and is shown as **Former member**: planning votes, refinement answers, retrospective cards and votes, and action items.

If you are the only owner of an organisation that has other members, hand ownership on first (or delete the organisation, on the hosted service). If you are the only person in an organisation, it is deleted with your account.

### Deleting an organisation

On the hosted service, an owner can delete their organisation from the **Account** page by typing its name to confirm. It removes the organisation for everyone in it, with all its planning sessions, retrospectives, refinement meetings, tracker connections and invitations. It cannot be undone. People's accounts are kept.

A self-hosted install has no such option: it is the organisation.

## Hosted service mode

When OpenSCRUM runs with [`MULTI_TENANT`](/self-hosting/configuration#multi-tenant) switched on, sign-up stays open: anyone can create an account and their own organisation. Invitations work the same way within each organisation.
