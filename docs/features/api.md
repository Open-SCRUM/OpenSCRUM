# API

Everything the OpenSCRUM web app does goes through a REST API, and you can use it too: start a planning session from your CI, add stories from a script, or read a session's summary into a report. You sign requests with a **personal API token**.

The [OpenAPI document](/openapi.json) describes the routes for planning poker, retrospectives and refinement meetings, with the body each one takes. Load it into a tool such as Postman or Swagger UI, or have a code generator read it.

## Creating a token

1. Open **Account** and find **API tokens**.
2. Give the token a **name** that says what it is for, such as "CI".
3. Choose **what it can do** and when it **expires**. A new token is set to expire in 90 days: one that expires stops working by itself if it is forgotten or leaks, so choose **Never** only for a token you will look after.
4. Choose **Create token** and copy the token straight away.

The token is shown **once**. OpenSCRUM keeps only a fingerprint of it (a SHA-256 hash), so it cannot show it to you again. If you lose it, revoke it and make another. Every token starts with `os_`, which makes one that has leaked into a repository or a log easy to find.

Each token belongs to you and to the organisation you were working in when you made it. Under **API tokens** you can see when each one was last used, and **Revoke** the ones you no longer need. A revoked token stops working at once. You can have up to 25 tokens in an organisation.

Guests cannot make tokens, because they have no account.

## Scopes

| Scope | What the token can do |
|---|---|
| **Read only** | Make `GET` requests: list and read sessions, retrospectives and meetings, and read summaries. |
| **Read and write** | Everything its owner can do, including starting sessions, adding stories, voting and saving estimates, except changing the organisation's settings (below). |

A read-only token is refused (`403`) on anything but a `GET`.

## What a token can reach

A token **acts as you**, in its organisation, with the same permissions you have there. It sees only that organisation's data, and it can do nothing you could not do yourself. If you are only a member, your token cannot change settings that only owners and admins can change. If you leave the organisation or your account is deleted, your tokens stop working, and deleting your account deletes them.

Tokens never work for signing in or for your account: changing your password, downloading or deleting your account, managing sign-in connections and making or revoking tokens all need you to be signed in as yourself.

Nor can a token change the organisation's settings, even an owner's or an admin's: its [webhooks](./webhooks), the [Jira and Linear connections](./issue-trackers), [data retention](./data-retention), guest links, and the cards and board that new meetings start with. A token can read them, and is refused (`403`) when it tries to change them. So a token left in a script, or given to an [AI assistant](./mcp), cannot send your organisation's data somewhere new. Change them in **Settings**, signed in as yourself.

## Using a token

Send it in an `Authorization` header:

```sh
curl -H "Authorization: Bearer os_your-token" \
  https://app.open-scrum.com/api/planning/sessions
```

To start a session and add a story with a read and write token:

```sh
curl -X POST https://app.open-scrum.com/api/planning/sessions \
  -H "Authorization: Bearer os_your-token" \
  -H "Content-Type: application/json" \
  -d '{"name": "Sprint 42"}'
# {"id":"0b6c1b5e-…"}

curl -X POST https://app.open-scrum.com/api/planning/sessions/0b6c1b5e-…/stories \
  -H "Authorization: Bearer os_your-token" \
  -H "Content-Type: application/json" \
  -d '{"title": "As a user I can reset my password"}'
```

If you host OpenSCRUM yourself, use your own address in place of `https://app.open-scrum.com`.

Responses are JSON. Changes that have nothing to return answer `204`. Errors are JSON too, with a message, and use these statuses:

| Status | Meaning |
|---|---|
| `400` | The request was not valid. |
| `401` | The token is missing, wrong, expired or revoked. |
| `403` | You may not do this, or the token can only read. |
| `404` | It does not exist in the token's organisation. |
| `429` | Too many requests. |

## Rate limit

Each token may make **600 requests a minute**. Past that, requests are answered with `429` until the minute is over. The count is kept in the server's memory, so it starts again when the server restarts.

## Seeing every token

**Owners and admins** see every token in the organisation under **Settings → API tokens**: its name, whose it is, what it can do and when it was last used. They can revoke any of them, for instance a token that someone no longer needs. Other members do not see the section at all.

## Integrations and MCP

- Connect AI assistants (Claude Desktop, Claude Code, Cursor) using the [MCP server](./mcp).
- Connect no-code workflows using the [Zapier and n8n integrations](./integrations), which sign in with your personal API token and OpenSCRUM instance URL.

## Webhooks

The API is for asking OpenSCRUM things. To be told when something happens, such as a planning session ending, use [webhooks](./webhooks): OpenSCRUM sends a signed message to an address you choose. An owner's or admin's token can read the webhooks and their deliveries through the API, but not change them.
