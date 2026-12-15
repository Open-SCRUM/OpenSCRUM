# n8n-nodes-openscrum

Community nodes for [n8n](https://n8n.io) that connect to [OpenSCRUM](https://open-scrum.com) (hosted at `https://app.open-scrum.com` or any self-hosted instance) using OpenSCRUM's signed webhooks and REST API.

## Included nodes & credentials

- **OpenSCRUM API** (`openScrumApi` credential):
  - **OpenSCRUM URL** (defaults to `https://app.open-scrum.com`; enter your own `https://` URL if self-hosted)
  - **Personal API Token** (`Authorization: Bearer os_...`), tested against `GET /api/planning/sessions`
- **OpenSCRUM Trigger** (`openScrumTrigger` node):
  - Receives OpenSCRUM webhook deliveries for any combination of:
    - `meeting.created` — A meeting is started
    - `meeting.archived` — A meeting is archived
    - `meeting.revealed` — An async meeting is revealed
    - `estimate.agreed` — An estimate is agreed in planning poker
    - `action_item.created` — An action item is created
    - `refinement.outcome_recorded` — A refinement story outcome is recorded
  - Optional HMAC-SHA-256 verification of the `OpenSCRUM-Signature` header (`t=<unix>,v1=<hex>` over `t.rawBody`) with constant-time comparison and configurable replay tolerance (default 300s)
  - Clean handling of `webhook.test` deliveries from OpenSCRUM's **Send a test event** button
- **OpenSCRUM** (`openScrum` action node):
  - **Planning Session**: Create (with optional team, custom cards, and initial stories), Add Stories, List, Get Summary
  - **Retrospective**: Add Action Item (with optional owner and due date `YYYY-MM-DD`), List, Get Action Items (returns only action items, never retrospective cards), Get Summary
  - **Refinement Meeting**: List, Get Summary
  - **Team**: List

## Setting up webhooks

OpenSCRUM personal API tokens cannot create or change organisation settings (including webhooks) by design. To connect **OpenSCRUM Trigger**:

1. Add the **OpenSCRUM Trigger** node to an n8n workflow and select the events you want.
2. Copy the node's **Production Webhook URL** (or Test URL while building).
3. In OpenSCRUM (as an organisation owner or admin), open **Settings → Webhooks** and click **Add webhook**.
4. Paste the n8n Webhook URL, select the matching events, and save.
5. Copy the signing secret (`whsec_...`, shown once) and paste it into the trigger node's **Webhook Signing Secret** field.

## API token scopes

Create a personal API token under **Account → API tokens** in OpenSCRUM:

| Token scope | Supported operations |
|---|---|
| **Read only** | List Planning Sessions, List Retrospectives, List Refinements, List Teams, Get Planning Summary, Get Retrospective Action Items, Get Retrospective Summary, Get Refinement Summary |
| **Read and write** | All read operations plus Create Planning Session, Add Stories, and Add Action Item |

## Installing in self-hosted n8n

### From npm (once published)

1. In n8n, open **Settings → Community Nodes**.
2. Select **Install a community node**.
3. Enter `n8n-nodes-openscrum` and confirm.

Or install manually in your n8n custom extensions directory (`~/.n8n/nodes`):

```sh
cd ~/.n8n/nodes
npm install n8n-nodes-openscrum
```

### From this repository (before publishing)

```sh
pnpm install
pnpm --filter n8n-nodes-openscrum build
cd ~/.n8n/nodes
npm install /path/to/OpenSCRUM/packages/n8n-nodes-openscrum
```

Restart n8n and search for **OpenSCRUM** in the node palette.

## Publishing to npm

1. Verify tests, typecheck, and build:
   ```sh
   pnpm --filter n8n-nodes-openscrum typecheck
   pnpm --filter n8n-nodes-openscrum test
   pnpm --filter n8n-nodes-openscrum build
   ```
2. Verify the tarball includes `dist/` and both `openscrum.svg` icons:
   ```sh
   cd packages/n8n-nodes-openscrum
   npm pack --dry-run
   ```
3. Publish publicly with provenance:
   ```sh
   npm publish --access public
   ```

## License

AGPL-3.0-only
