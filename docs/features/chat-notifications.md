# Slack and Microsoft Teams

A team can connect Slack or Microsoft Teams in two ways:

- **Incoming webhooks (one-way, zero app setup):** paste a channel's incoming-webhook address and OpenSCRUM posts there when one of the team's meetings starts, when an async meeting is about to close, and when a meeting ends, with a short summary and a link back to it. Each message can be turned off.
- **Two-way Slack and Microsoft Teams bot (optional):** register a Slack app or Azure Bot so team members can submit [daily stand-ups](./standups) directly from a chat modal or Adaptive Card, launch ceremonies with `/openscrum start <kind>`, and receive closing-soon nudges for async sessions.

Both live under a [team's](./accounts-and-organisations#teams) **Team settings**, where **owners, admins and the team's admins** configure them. Nobody else sees those sections. Meetings that belong to the whole organisation rather than a team are not announced.

## Connecting Slack

1. Go to [api.slack.com/apps](https://api.slack.com/apps) and choose **Create New App**, then **From scratch**. Give it a name such as "OpenSCRUM" and pick your workspace.
2. In the app's settings, open **Incoming Webhooks** and switch **Activate Incoming Webhooks** on.
3. Choose **Add New Webhook to Workspace** (or **Add New Webhook**), pick the channel the team's messages should go to, and choose **Allow**.
4. Copy the **Webhook URL**. It starts with `https://hooks.slack.com/services/`.
5. In OpenSCRUM, open **Team**, choose **Team settings** for the team, and find **Slack or Microsoft Teams**.
6. Choose **Slack**, paste the address, choose the language of the messages and which messages to send, and choose **Connect**.
7. Choose **Send a test message**, and check that it appears in the channel.

A workspace that does not allow people to make apps needs a Slack administrator to do steps 1 to 4, or to approve the app.

## Connecting Microsoft Teams

Teams posts messages from a **workflow** (Power Automate) that receives them.

1. In Teams, go to the channel, choose **⋯** (More options) next to its name, then **Workflows**.
2. Choose the template **Post to a channel when a webhook request is received**.
3. Give the workflow a name such as "OpenSCRUM", check the team and channel it posts to, and choose **Add workflow**.
4. Copy the address it shows. It looks like `https://….logic.azure.com:443/workflows/…` or `https://….api.powerplatform.com:443/powerautomate/automations/direct/workflows/…`.
5. In OpenSCRUM, open **Team**, choose **Team settings** for the team, and find **Slack or Microsoft Teams**.
6. Choose **Microsoft Teams**, paste the address, choose the language of the messages and which messages to send, and choose **Connect**.
7. Choose **Send a test message**, and check that it appears in the channel.

The messages appear as posted by the person who made the workflow, through the Workflows app. If that person leaves your organisation, make the workflow again and paste its new address.

An older **Incoming Webhook** connector works too, with an address such as `https://<your-tenant>.webhook.office.com/webhookb2/…`. Microsoft is retiring those connectors, so use a workflow for a new channel.

## Which addresses are accepted

- **Slack:** only `https://hooks.slack.com/services/…`, the address of an incoming webhook.
- **Microsoft Teams:** a workflow's address on `logic.azure.com` or `api.powerplatform.com`, or a connector's on `webhook.office.com` (or the oldest ones on `outlook.office.com`).

Anything else is refused when you connect, as is an address that is not `https://`. On the hosted service, an address that leads to a private network is refused as for any [webhook](./webhooks#which-addresses-are-allowed), both when you connect and when a message is sent, and redirects are never followed.

The address lets anyone who has it post in the channel, so OpenSCRUM stores it **encrypted** and never shows it again: the settings show only the chat, its host and its last four characters. To change it, paste a new one and choose **Save**. Leave the field empty to keep the one you have. Changing between Slack and Teams needs a new address, and messages still waiting to be sent to the old one are dropped.

## The messages

| Message | Sent when | What it says |
|---|---|---|
| **A meeting started** | A planning poker session, retrospective, refinement meeting or health check of the team is started | The kind of meeting and its name, and a link to join |
| **An async meeting closes soon** | About **1 hour** before the end time of an async [planning poker session](./planning-poker#async-sessions), [retrospective](./retrospectives#async-sessions), [health check](./health-checks#async-sessions) or [refinement prep](./refinement#async-sessions), once | The kind of meeting, its name, the time it closes (in UTC), and a link to take part |
| **A meeting ended** | A meeting is archived, or an async meeting is revealed at its end time or earlier | The kind of meeting, its name, a short summary and a link to see how it went |

The short summary is a line of counts:

- **Planning poker:** how many of the stories were estimated, and the total when the cards are numbers.
- **Retrospective:** how many cards were written and how many action items agreed.
- **Refinement:** how many stories were decided, and how many are ready, need work or were split.
- **Health check:** how many areas were rated, by how many people, and how many action items were agreed.

The whole summary is a click away, in OpenSCRUM. Like webhooks, the messages **never say who voted what or who wrote a retrospective card**.

An async meeting started with less than an hour to go has no "closes soon" message: the "started" one has only just been posted. An async meeting that is revealed and later archived has a "meeting ended" message both times.

Each message is written in the **language chosen for the channel** (British English or German), which starts as yours when you connect it. Slack messages use Block Kit; Teams messages are Adaptive Cards.

## When messages do not get through

Messages go through the same queue as [webhooks](./webhooks#answering-retries-and-failures): one that fails is tried again after 1, 5, 30, 120, 360 and 720 minutes, about 20 hours in all. Slack and Teams answer with a success when they have posted it.

While the latest message has failed, the team's settings say so in red, with since when and the latest error, until one gets through. A channel is never turned off by itself: a Slack webhook whose app was removed, or a Teams workflow that was deleted or turned off, keeps failing until you paste a new address or choose **Disconnect**.

The **test message** is sent at once and tried only once. It does not mark the channel as failing. Test messages are limited together with webhook test events: on the hosted service, 10 every 10 minutes for each organisation (`RATE_LIMIT_WEBHOOK_TESTS`, see [Limits](/self-hosting/limits)).

**Disconnect** removes the channel and any of its messages still waiting to be sent. Deleting the team does the same.

## Two-way Slack and Microsoft Teams bot {#two-way-bot}

Teams that want interactive stand-ups, slash commands and targeted async nudges can link their channel to the optional OpenSCRUM Slack or Microsoft Teams bot app. An instance administrator first configures the bot credentials in **Instance settings → Slack and Microsoft Teams bots** (or via environment variables; see [Slack bot](/self-hosting/configuration#slack-bot) and [Microsoft Teams bot](/self-hosting/configuration#microsoft-teams-bot)).

### Linking a team's channel

1. Invite the OpenSCRUM bot app to the team's Slack or Microsoft Teams channel.
2. In OpenSCRUM, open **Team → Team settings → Two-way Slack or Microsoft Teams bot**.
3. Choose **Slack** or **Microsoft Teams**, enter the channel's ID (e.g. `C01234567` in Slack or `19:…@thread.tacv2` in Teams), choose which [daily stand-up](./standups) to link (or let OpenSCRUM pick the team's latest active stand-up), and optionally set a daily stand-up prompt time and IANA time zone.
4. Choose **Connect bot**. You can test the channel straight away with **Post stand-up prompt now**.

On multi-workspace Slack installs, a team can also enter its own encrypted `xoxb-…` Bot User OAuth Token instead of using the instance's default `SLACK_BOT_TOKEN`.

### Identity matching and security

- Every incoming Slack command and interaction is verified with `X-Slack-Signature` and `X-Slack-Request-Timestamp` (HMAC-SHA256 over the raw request body, 5-minute replay window, constant-time comparison).
- Every incoming Microsoft Teams Bot Framework activity is verified with RS256 JWT validation against Microsoft's Bot Framework OpenID JWKS endpoint (`iss`, `aud` matching `TEAMS_BOT_APP_ID`, expiry and `serviceUrl` checks), and outbound connector calls only allow official Microsoft Bot Framework HTTPS hosts.
- Chat users are mapped to OpenSCRUM accounts **strictly by verified email address** and must be current members of both the organisation and the linked team before they can submit stand-up answers or start meetings.

### Daily stand-ups in chat

- At the team's configured daily prompt time (optionally weekdays only), OpenSCRUM posts a prompt once per day in the linked channel.
- In **Slack**, clicking **Post stand-up update** (or running `/openscrum standup`) opens a Slack modal with today's stand-up questions pre-filled with any answers you already saved.
- In **Microsoft Teams**, the prompt is an interactive Adaptive Card (or run `/openscrum standup` / `@OpenSCRUM standup`) with input boxes for each question.
- Submitting writes immediately to today's stand-up in OpenSCRUM (updating live viewers over WebSockets) and posts or updates the combined daily stand-up summary in the channel.

### Quick ceremony commands

Run `/openscrum start <kind> [optional name]` in Slack (or `@OpenSCRUM start <kind> [optional name]` in Teams) to create a meeting for the linked team and post its join link in the channel:

| Command | Meeting started |
|---|---|
| `/openscrum start planning [name]` | Planning poker session (using the team's default cards) |
| `/openscrum start retro [name]` | Retrospective (using the team's default board, votes and privacy setting) |
| `/openscrum start refinement [name]` | Refinement meeting |
| `/openscrum start standup [name]` | Daily stand-up |
| `/openscrum start health-check [name]` | Team health check (using the team's default privacy setting) |

### Targeted async nudges

About **1 hour** before an open async meeting closes, if **async nudges** are enabled for the team's bot:

- **Planning poker, retrospectives and refinement:** OpenSCRUM finds team members who have not yet finished and sends them a direct message (falling back to a channel mention if DMs are unavailable) with the closing time and link. Nudges **never** expose anyone's votes, cards or understanding checks.
- **Health checks:** to preserve strict anonymity, OpenSCRUM **never** looks up, DMs or mentions specific non-voters and never reveals who has voted. It posts only a generic channel-level anonymous reminder with the closing time and link.
