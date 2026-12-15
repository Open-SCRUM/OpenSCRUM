# Zapier and n8n

Connect OpenSCRUM to hundreds of other tools without writing code. Both integrations sit directly on top of OpenSCRUM's [REST API](./api) and signed [webhooks](./webhooks), and work with both the hosted service (`https://app.open-scrum.com`) and self-hosted `https://` installations.

- **n8n community node:** `n8n-nodes-openscrum` (in [`packages/n8n-nodes-openscrum`](https://github.com/Open-SCRUM/OpenSCRUM/tree/main/packages/n8n-nodes-openscrum))
- **Zapier CLI app:** `zapier-openscrum` (in [`packages/zapier-openscrum`](https://github.com/Open-SCRUM/OpenSCRUM/tree/main/packages/zapier-openscrum))

## Before you start

1. Create a [personal API token](./api#creating-a-token) under **Account → API tokens**.
   - Choose **Read only** if your workflow only lists meetings or reads summaries and action items.
   - Choose **Read and write** if your workflow creates planning sessions, adds stories, or adds retrospective action items.
2. Note your OpenSCRUM instance URL: `https://app.open-scrum.com` for the hosted service, or your own `https://` address if you self-host.
3. For **triggers**, you also need an **owner or admin** account in OpenSCRUM to add the Zapier or n8n webhook URL under **Settings → Webhooks**.

::: tip Why webhooks are pasted into Settings → Webhooks
By design, [personal API tokens cannot change organisation settings](./api#what-a-token-can-reach), including webhooks (`POST /api/webhooks` returns `403` for tokens). That ensures a leaked token can never redirect your organisation's events to a third-party address. Instead, copy the webhook URL from Zapier or n8n and add it under **Settings → Webhooks**, signed in as an owner or admin.
:::

## Triggers

Both the Zapier app and the n8n **OpenSCRUM Trigger** node support all six OpenSCRUM organisation webhook events:

| Event | Triggered when | Key fields |
|---|---|---|
| `meeting.created` | A planning poker session, retrospective, refinement meeting, health check, or sprint review is started. | `meeting` (`id`, `type`, `name`, `teamId`, `url`) |
| `meeting.archived` | One of those meetings is archived. | `meeting` |
| `meeting.revealed` | An async meeting is revealed, at its end time or earlier. Never includes individual votes or cards. | `meeting` |
| `estimate.agreed` | A team saves an agreed estimate for a story in planning poker. Never includes individual votes. | `meeting`, `story` (`id`, `title`, `key`, `url`), `estimate` |
| `action_item.created` | An action item is added in a retrospective, health check, or sprint review. | `meeting`, `actionItem` (`id`, `title`, `owner`, `area`) |
| `refinement.outcome_recorded` | A story's outcome (`ready`, `needs-work`, or `split`) is recorded in refinement. | `meeting`, `story`, `outcome`, `splitTitles` |

### Verifying webhook signatures

When you create a webhook under **Settings → Webhooks**, OpenSCRUM shows a signing secret starting with `whsec_` **once**. Every delivery includes an `OpenSCRUM-Signature` header formatted as `t=<unix seconds>,v1=<hex HMAC-SHA-256 of "t.rawBody">`.

Paste that `whsec_…` secret into the **Webhook Signing Secret** field in the n8n trigger node or Zapier trigger step. Both integrations verify the signature with constant-time comparison (`crypto.timingSafeEqual`) against the raw request body and enforce a replay window (default 300 seconds), rejecting forged or tampered deliveries with HTTP `401`.

Test deliveries sent via **Send a test event** (`webhook.test`) are acknowledged cleanly with HTTP `200` without firing downstream workflow actions.

## Actions and searches

| Action | Endpoint | Token scope | Notes |
|---|---|---|---|
| **Create planning session** | `POST /api/planning/sessions` (+ `/stories` or `/stories/bulk` when initial stories are given) | Read and write | Supports optional `teamId`, custom `cards`, and up to 100 initial stories (one title per line or JSON array of `{ title, description }`). |
| **Add stories to planning session** | `POST /api/planning/sessions/:id/stories/bulk` or `/stories` | Read and write | Uses `/stories/bulk` for title-only lists and sequential `/stories` calls when descriptions are provided. |
| **Add action item** | `POST /api/retrospectives/:id/actions` | Read and write | Supports optional `ownerId` (UUID) and optional `dueOn` (`YYYY-MM-DD`). The retrospective must be in the **Discuss** phase and not archived. |
| **List planning sessions** | `GET /api/planning/sessions` | Read only | Filter by `archived` (`true`) and optional `team` (`mine` or a team UUID). |
| **List retrospectives** | `GET /api/retrospectives` | Read only | Filter by `archived` and optional `team`. |
| **List refinement meetings** | `GET /api/refinements` | Read only | Filter by `archived` and optional `team`. |
| **Get planning session summary** | `GET /api/planning/sessions/:id/summary` | Read only | Returns story rows, agreed estimates, vote spread, total, and unestimated stories. |
| **Get retrospective action items** | `GET /api/retrospectives/:id` | Read only | Returns only the retrospective's metadata, action items, and unfinished items from the previous retrospective — never private cards. |
| **Get retrospective summary** | `GET /api/retrospectives/:id/summary` | Read only | Returns the plain-text summary (no card authors). |
| **Get refinement summary** | `GET /api/refinements/:id/summary` | Read only | Returns each story's outcome, notes, criteria, and split titles. |
| **List teams** (n8n) | `GET /api/teams` | Read only | Lists the organisation's teams and their IDs. |

## Setting up n8n

### Installing the community node

Once `n8n-nodes-openscrum` is published to npm:

1. In your self-hosted n8n instance, open **Settings → Community Nodes**.
2. Choose **Install a community node**, enter `n8n-nodes-openscrum`, and confirm.

To install directly from a checkout of OpenSCRUM before publishing:

```sh
pnpm install
pnpm --filter n8n-nodes-openscrum build
cd ~/.n8n/nodes
npm install /path/to/OpenSCRUM/packages/n8n-nodes-openscrum
```

Restart n8n, then create an **OpenSCRUM API** credential with your instance URL and personal API token. n8n tests the credential against `GET /api/planning/sessions`.

### Publishing `n8n-nodes-openscrum` to npm

```sh
pnpm --filter n8n-nodes-openscrum typecheck
pnpm --filter n8n-nodes-openscrum test
pnpm --filter n8n-nodes-openscrum build
cd packages/n8n-nodes-openscrum
npm publish --access public
```

## Setting up Zapier

The Zapier integration lives in `packages/zapier-openscrum` and follows the standard Zapier Platform CLI layout (`authentication.ts`, `triggers/webhooks.ts`, `creates/`, `searches/`, and `index.ts`).

### Connecting your OpenSCRUM account

1. Add an OpenSCRUM trigger, create, or search step in a Zap.
2. Sign in with:
   - **OpenSCRUM Instance URL** (defaults to `https://app.open-scrum.com`, or your self-hosted `https://` URL)
   - **Personal API Token** (`os_…`)
3. Zapier checks the connection against `GET /api/planning/sessions`.

### Pushing with the Zapier CLI (`zapier push`)

```sh
npm install -g zapier-platform-cli
zapier login

pnpm install
pnpm --filter zapier-openscrum typecheck
pnpm --filter zapier-openscrum test
pnpm --filter zapier-openscrum build

cd packages/zapier-openscrum
cp .zapierapprc.example .zapierapprc
zapier register "OpenSCRUM"   # first time only
zapier validate
zapier push
```

See `packages/zapier-openscrum/README.md` for the full public Zapier App Directory review checklist.

## Security and privacy

- **Least privilege:** Use a **Read only** token whenever a workflow only lists meetings or reads summaries. Give **Read and write** tokens an expiry date under **Account → API tokens** and revoke them when no longer needed.
- **Token redaction:** Neither integration writes your personal API token to logs or echoes it in error messages.
- **Privacy preserved:** OpenSCRUM webhooks never include individual planning poker votes or retrospective card authors, and the **Get retrospective action items** operation returns only action items and meeting metadata, stripping retrospective cards.
