# Webhooks

A webhook tells another system when something happens in OpenSCRUM. When a planning session ends you can post its estimates to Slack, and when a retrospective agrees an action item you can create a ticket in a tracker OpenSCRUM does not support. OpenSCRUM sends a small JSON message to an address you choose, signed so that you know it came from your organisation.

Webhooks belong to an organisation, and only **owners and admins** can see and manage them. They are under **Settings**, in **Webhooks**, and members do not see that section.

The people who run the server have webhooks of their own, which hear when organisations are created and people sign up. See [Instance webhooks](#instance-webhooks).

::: tip Posting in Slack or Microsoft Teams
A webhook's message is OpenSCRUM's own JSON, which Slack and Teams cannot read as it is. To have a team's meetings announced in a channel, connect it under the team's settings instead: see [Slack and Microsoft Teams](./chat-notifications). Those messages go through the same queue and retries as webhooks.

To connect OpenSCRUM webhooks to other tools without writing a receiver yourself, see [Zapier and n8n](./integrations).
:::

## Adding a webhook

1. Open **Settings** and find **Webhooks**.
2. Enter the **address** OpenSCRUM should send to.
3. Choose the **events** it should receive.
4. Choose **Add webhook** and copy the **signing secret** straight away.

The secret is shown **once**. It starts with `whsec_`. You need it to [check that a message is genuine](#verifying-signatures). If you lose it, choose **New secret** on the webhook: a new one is made and shown, and the old one stops working at once.

Each webhook has an **enabled** switch. A webhook that is turned off receives nothing, and events that happen meanwhile are not sent later. An organisation can have 20 webhooks.

### Which addresses are allowed

- The address must start with `https://`.
- On a self-hosted install, `http://localhost` is allowed too, for trying a receiver on your own machine, and so is any address your server can reach, including ones on your own network.
- On the hosted service (`MULTI_TENANT=true`), OpenSCRUM refuses an address that leads to a private network, to the server itself or to a link-local address (`10.x.x.x`, `172.16.x.x` to `172.31.x.x`, `192.168.x.x`, `127.x.x.x`, `169.254.x.x`, `::1` and the like). It looks the name up and checks what it finds both when you save the webhook and each time it sends, and connects only to an address that passed.
- OpenSCRUM **never follows a redirect**. A receiver that answers with a redirect has not received the message, and the delivery counts as failed. Give the address the redirect leads to instead.

## Events

| Event | Sent when |
|---|---|
| `meeting.created` | A planning poker session, retrospective, refinement meeting or health check is started. This includes the planning session that refinement creates when you plan the ready stories. |
| `meeting.archived` | One of those is archived. |
| `meeting.revealed` | An [async planning poker session](./planning-poker#async-sessions), [async retrospective](./retrospectives#async-sessions), [async health check](./health-checks#async-sessions) or [async refinement prep](./refinement#async-sessions) is revealed: at its end time, or earlier if someone chose **Reveal now** / **Start live walkthrough**. Sent once. |
| `estimate.agreed` | A team saves the agreed estimate for a story in planning poker. |
| `action_item.created` | An action item is added in a retrospective or a health check. |
| `refinement.outcome_recorded` | A story's outcome (Ready, Needs work or Split) is recorded in refinement. Clearing an outcome sends nothing. |

Every webhook chooses which of these it receives.

Payloads hold the ids and names of things and a link back to OpenSCRUM, built from the address of your installation (`PUBLIC_URL`). They **never say how anyone voted, and never say who wrote a retrospective card**. For an estimate they carry the story and the agreed value and nothing about the votes behind it.

## What a message looks like

Every message is a JSON object with the same outer shape. What is specific to the event is in `data`.

```json
{
  "id": "5f0c3c3e-8a6f-4d6e-9d2b-0c1d6b0f6a11",
  "event": "estimate.agreed",
  "createdAt": "2026-11-23T09:41:07.512Z",
  "organizationId": "7a1f2b34-5c6d-4e7f-8091-a2b3c4d5e6f7",
  "data": { }
}
```

| Field | Meaning |
|---|---|
| `id` | The delivery's id, the same as the `OpenSCRUM-Delivery` header. It stays the same when OpenSCRUM retries, so you can use it to spot a message you have already handled. |
| `event` | The event's name. |
| `createdAt` | When the event happened. |
| `organizationId` | The organisation it happened in. [Instance webhooks](#instance-webhooks) leave it out. |
| `data` | What happened. See below. |

A **meeting** is described the same way everywhere:

```json
{
  "id": "0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10",
  "type": "planning",
  "name": "Sprint 42",
  "teamId": null,
  "url": "https://app.open-scrum.com/planning/0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10"
}
```

`type` is `planning`, `retrospective`, `refinement` or `health_check`. `teamId` is the team the meeting belongs to, or `null`.

### `meeting.created`, `meeting.archived` and `meeting.revealed`

```json
{ "meeting": { "id": "…", "type": "retrospective", "name": "Sprint 42", "teamId": null, "url": "…" } }
```

`meeting.revealed` only says that the meeting was revealed. It never carries a vote or a card: those are read in OpenSCRUM, by people who may see them.

### `estimate.agreed`

```json
{
  "meeting": { "id": "…", "type": "planning", "name": "Sprint 42", "teamId": null, "url": "…" },
  "story": {
    "id": "…",
    "title": "As a user I can reset my password",
    "key": "OPE-12",
    "url": "https://linear.app/example/issue/OPE-12"
  },
  "estimate": "5"
}
```

`key` and `url` are the story's issue in Jira or Linear, and are `null` for a story that was typed in. `estimate` is the card the team chose, as text, so it can be `"5"` or `"M"` or `"?"`.

### `action_item.created`

```json
{
  "meeting": { "id": "…", "type": "health_check", "name": "Team health check", "teamId": null, "url": "…" },
  "actionItem": {
    "id": "…",
    "title": "Book a room for the demo",
    "owner": { "id": "…", "name": "Alex" },
    "area": "Teamwork"
  }
}
```

`owner` is who the action item was given to, or `null`. `area` is the health check area it was raised about; it is only there for health checks.

### `refinement.outcome_recorded`

```json
{
  "meeting": { "id": "…", "type": "refinement", "name": "Backlog refinement", "teamId": null, "url": "…" },
  "story": { "id": "…", "title": "As a user I can reset my password", "key": null, "url": null },
  "outcome": "split",
  "splitTitles": ["Email the reset link", "Choose a new password"]
}
```

`outcome` is `ready`, `needs-work` or `split`. `splitTitles` is only there for `split`.

## Headers

Every request is a `POST` with a JSON body and these headers:

| Header | Value |
|---|---|
| `Content-Type` | `application/json` |
| `User-Agent` | `OpenSCRUM-Webhooks` |
| `OpenSCRUM-Event` | The event's name, such as `estimate.agreed`. |
| `OpenSCRUM-Delivery` | The delivery's id. |
| `OpenSCRUM-Signature` | `t=<unix time>,v1=<signature>`. See below. |

## Verifying signatures

Anyone who knows your address could send a message to it, so check the signature before you trust one. OpenSCRUM signs `t.body`, which is the time in `t` (seconds since 1970), a full stop and then the request body exactly as it was sent, with HMAC-SHA-256 and your webhook's signing secret as the key. The result, in hexadecimal, is `v1`.

To check a message:

1. Read `t` and `v1` from the `OpenSCRUM-Signature` header.
2. Work out the HMAC-SHA-256 of `t`, a full stop and the **raw** body, keyed with the secret. Use the body as bytes received, not JSON that has been parsed and written out again, which can differ.
3. Compare it with `v1` in constant time.
4. Refuse the message if `t` is too far from your clock (five minutes is usual), so that a captured message cannot be played back later.

In Node.js:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Whether a request really came from OpenSCRUM.
 * `header` is the OpenSCRUM-Signature header and `rawBody` is the body exactly as received.
 */
export function verifySignature(secret, header, rawBody, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(',').map((part) => part.split('=')));
  const time = Number(parts.t);
  if (!Number.isInteger(time)) return false;
  if (Math.abs(Date.now() / 1000 - time) > toleranceSeconds) return false;

  const expected = createHmac('sha256', secret).update(`${time}.${rawBody}`).digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
```

A small receiver that uses it:

```js
import { createServer } from 'node:http';
import { verifySignature } from './verify.js';

createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const rawBody = Buffer.concat(chunks).toString('utf8');

  if (!verifySignature(process.env.WEBHOOK_SECRET, request.headers['openscrum-signature'] ?? '', rawBody)) {
    response.writeHead(401).end();
    return;
  }
  const message = JSON.parse(rawBody);
  console.log(message.event, message.data);
  response.writeHead(204).end();
}).listen(8080);
```

## Answering, retries and failures

Answer with any `2xx` status as soon as you have the message, and do the slow work afterwards. OpenSCRUM waits **10 seconds**. Anything else, whether a different status, a redirect, no answer or no connection, counts as a failure.

A failed delivery is tried again, waiting longer each time:

| Try | Wait before it |
|---|---|
| 2nd | 1 minute |
| 3rd | 5 minutes |
| 4th | 30 minutes |
| 5th | 2 hours |
| 6th | 6 hours |
| 7th | 12 hours |

After the 7th try, about 20 hours after the first, the delivery is marked **failed** and OpenSCRUM stops. Queued messages are sent about every ten seconds, so a message normally arrives within a few seconds of the event. Messages are not guaranteed to arrive in the order things happened, and one can arrive more than once, so use the delivery `id` to ignore a repeat.

### Turned off automatically

If every delivery to a webhook fails for **3 days** without a single one getting through, OpenSCRUM turns the webhook off so that it stops sending to an address that is not listening. The webhook then says when the failures began and the last error. Fix the receiver, then turn the webhook back on. Anything queued while it was off is not sent, and a message that gets through at any time clears the count.

## The delivery log

Open a webhook's **Deliveries** to see its last 50 deliveries, newest first. Each shows the event, its status (**Delivered**, **Waiting to retry** or **Failed**), the answer the receiver gave, how many tries it took and when it was last tried, and the reason when it failed.

- **Send a test event** sends a small `webhook.test` message now, even if the webhook is turned off, and shows how it went. It is tried once, and does not count towards turning the webhook off.
- **Redeliver** sends a past delivery again, with the same event and data, as a new delivery with a new id.

## Data and retention

A delivery's message is kept in the log with it. Only the 50 newest deliveries of each webhook are kept. If the organisation has [data retention](./data-retention) turned on, deliveries older than its number of days are deleted along with the old meetings, because they name them. Deleting an organisation deletes its webhooks and their deliveries.

## Instance webhooks {#instance-webhooks}

An instance webhook tells the people who run the server when an **organisation is created** or **someone signs up**, for example to post to a Slack channel or to add the customer to a CRM. Only [instance administrators](/self-hosting/configuration#instance-admin-emails) can see and manage them: an install's organisation owners on a self-hosted install, and the people listed in `INSTANCE_ADMIN_EMAILS` on the hosted service. An organisation's owners and admins never see them, on either.

Open the account menu, choose **Instance settings**, and find **Instance webhooks**. They are added, changed, tested and deleted just like an organisation's, with the same signing secret shown once, the same [headers](#headers) and [signatures](#verifying-signatures), the same [retries](#answering-retries-and-failures), the same turning off after 3 days of failures, the same [delivery log](#the-delivery-log), and the same [rules about addresses](#which-addresses-are-allowed). The instance can have 20.

They belong to no organisation, so deleting an organisation, or its data retention, leaves them and their deliveries alone, and their messages have no `organizationId`. When someone deletes their account, the deliveries that name them are deleted from the log, including any still waiting to be sent.

| Event | Sent when |
|---|---|
| `organisation.created` | An organisation is created. |
| `user.signed_up` | Someone has a new account. Where the server sends email, so that people must confirm their address, it is sent once they have confirmed it. Otherwise, and for accounts that need no confirming (signing in with Microsoft or Google, and people imported from a directory), it is sent when the account is made. |

Each is sent **once** for each organisation and each account, whichever way it was made. Organisations and accounts that existed before you upgraded to a version with instance webhooks are never announced.

No message ever holds an **email address**: people are named and given by their id.

### `organisation.created`

```json
{
  "organisation": { "id": "7a1f2b34-5c6d-4e7f-8091-a2b3c4d5e6f7", "name": "Acme", "createdAt": "2026-11-23T09:41:07.512Z" },
  "method": "sign_up",
  "createdBy": { "id": "3c2d1e0f-4a5b-4c6d-8e7f-90a1b2c3d4e5" }
}
```

`method` is how the organisation was made: `setup` for the one a self-hosted install makes in its [setup wizard](/self-hosting/installation#first-start), or `sign_up` for one made by someone who signed up to the hosted service. `createdBy` is the account that made it, who is its first owner.

### `user.signed_up`

```json
{
  "user": { "id": "3c2d1e0f-4a5b-4c6d-8e7f-90a1b2c3d4e5", "name": "Ada Lovelace" },
  "method": "invitation",
  "organisation": { "id": "7a1f2b34-5c6d-4e7f-8091-a2b3c4d5e6f7", "name": "Acme" }
}
```

`method` is how the account was made:

| `method` | Meaning |
|---|---|
| `password` | Signed up with an email address and password. |
| `microsoft` | Signed up with a Microsoft work or school account. |
| `google` | Signed up with a Google account. |
| `invitation` | Made to accept an invitation, with a password or with Microsoft or Google. |
| `import` | Added by an owner or admin who [imported people](./accounts-and-organisations#importing-people) from Microsoft or Google. |

`organisation` is the organisation they are joining: the one that invited them, or the one they were imported into. It is `null` otherwise, for example for someone who signs up to the hosted service and then creates an organisation, which sends its own `organisation.created`.

## Using the API

Webhooks can also be read with the [API](./api), with a token that belongs to an owner or admin: `GET /api/webhooks` and `GET /api/webhooks/:id/deliveries`. A token cannot add, change, test, redeliver or delete them, or make a new secret, so that a token cannot send the organisation's data somewhere new. Do that under **Settings → Webhooks**, signed in as yourself.

Instance webhooks have the same routes under `/api/instance/webhooks`, for a signed-in instance administrator. API tokens belong to an organisation, so they cannot use them.
