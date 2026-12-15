# zapier-openscrum

Zapier CLI integration for [OpenSCRUM](https://open-scrum.com) (hosted at `https://app.open-scrum.com` or any self-hosted `https://` instance), built on OpenSCRUM's signed webhooks and REST API.

## Authentication

Uses custom authentication with two fields:

- **OpenSCRUM Instance URL**: defaults to `https://app.open-scrum.com`; supports any self-hosted `https://` URL.
- **Personal API Token**: created under **Account → API tokens** in OpenSCRUM (`Authorization: Bearer os_...`).

Connections are verified via `GET /api/planning/sessions`, which works for both **Read only** and **Read and write** tokens across all organisation roles.

## Triggers (Webhooks)

All six OpenSCRUM organisation webhook events are exposed as instant hook triggers:

| Trigger key | OpenSCRUM event | Description |
|---|---|---|
| `meeting_created` | `meeting.created` | A planning poker session, retrospective, refinement meeting, health check, or sprint review is started |
| `meeting_archived` | `meeting.archived` | A meeting is archived |
| `meeting_revealed` | `meeting.revealed` | An async meeting is revealed at its end time or earlier |
| `estimate_agreed` | `estimate.agreed` | An estimate is agreed for a story in planning poker (never includes individual votes) |
| `action_item_created` | `action_item.created` | An action item is created in a retrospective, health check, or sprint review |
| `refinement_outcome_recorded` | `refinement.outcome_recorded` | A story's outcome (`ready`, `needs-work`, or `split`) is recorded in refinement |

Because OpenSCRUM personal API tokens cannot create or change organisation settings (including webhooks), configure the trigger by pasting Zapier's generated webhook URL into OpenSCRUM under **Settings → Webhooks** (as an owner or admin), selecting the matching event, and optionally pasting the `whsec_...` signing secret into the trigger's **Webhook Signing Secret** field for HMAC-SHA-256 `OpenSCRUM-Signature` verification.

## Actions (Creates & Searches)

### Creates (require a **Read and write** token)

- **`create_planning_session`** — Create a planning poker session with optional `teamId`, custom `cards`, and initial `stories`
- **`add_planning_stories`** — Add up to 100 stories to an existing planning session
- **`create_action_item`** — Add an action item to a retrospective in the Discuss phase (with optional `ownerId` and `dueOn` in `YYYY-MM-DD`)

### Searches (work with a **Read only** or **Read and write** token)

- **`find_planning_sessions`** — List or filter planning sessions (`archived`, `team`, `nameQuery`)
- **`find_retrospectives`** — List or filter retrospectives (`archived`, `team`, `nameQuery`)
- **`find_refinements`** — List or filter refinement meetings (`archived`, `team`, `nameQuery`)
- **`get_meeting_summary`** — Read a planning session, retrospective, or refinement meeting summary
- **`get_retrospective_action_items`** — Read a retrospective's action items without exposing retrospective cards

## Local testing & build

```sh
pnpm --filter zapier-openscrum typecheck
pnpm --filter zapier-openscrum test
pnpm --filter zapier-openscrum build
```

## Pushing with Zapier CLI (`zapier push`)

1. Install the Zapier Platform CLI globally and log in:
   ```sh
   npm install -g zapier-platform-cli
   zapier login
   ```
2. Build the compiled CommonJS bundle:
   ```sh
   pnpm --filter zapier-openscrum build
   ```
3. Register or link the app inside `packages/zapier-openscrum`:
   ```sh
   cd packages/zapier-openscrum
   cp .zapierapprc.example .zapierapprc
   zapier register "OpenSCRUM"   # first time only; populates .zapierapprc with your app id
   ```
4. Validate and push to Zapier:
   ```sh
   zapier validate
   zapier push
   ```
5. Invite test users or promote a version:
   ```sh
   zapier users:add tester@example.com 0.1.0
   zapier promote 0.1.0
   ```

## Public Zapier App Review Checklist

Before submitting OpenSCRUM to the Zapier App Directory:

- [ ] App branding uploaded (256×256 SVG/PNG logo matching OpenSCRUM's icon, description, category **Project Management / Agile**)
- [ ] Authentication help text links to `https://docs.open-scrum.com/features/integrations` and explains how to create a personal API token under **Account → API tokens**
- [ ] All triggers include realistic `sample` payloads, complete `outputFields`, and clear webhook setup directions (`Settings → Webhooks`)
- [ ] All creates and searches tested live against a hosted `https://app.open-scrum.com` test organisation (and verified with a self-hosted `https://` instance)
- [ ] `zapier validate` passes with zero errors and zero warnings
- [ ] Error messages verified for invalid/expired tokens (`401`), read-only token calling a write action (`403`), missing resource (`404`), and rate limits (`429`), confirming the token is never echoed
- [ ] Dedicated test account credentials prepared for Zapier's review team (read-and-write token + sample meetings in Discuss/active state)

## License

AGPL-3.0-only
