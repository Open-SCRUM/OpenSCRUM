# Limits

OpenSCRUM limits how often its API can be used, and how much one account or organisation can do, so that a public server is hard to abuse: nobody can flood it with requests, guess passwords at speed, take every guest place in a meeting, or use its invitations to send spam from your email domain.

A self-hosted install has the same limits on requests as the hosted service. It has no daily caps on invitations, and no quotas on meetings or stories, unless you set them.

## How they work

- **Counted in the database.** Every instance counts in the same place, so the limits hold when you [run more than one](./scaling), and a restart or an update does not start them again.
- **Counted in windows.** A window starts with the first request it counts, and once it is over the count starts again from nothing. A limit of 600 a minute allows 600 requests in the minute after the first.
- **By address, person or organisation.** The address is the client's, worked out with [`TRUSTED_PROXIES`](./configuration#trusted-proxies): behind Caddy, the one Caddy forwards. People in an office who all come from one address share its limits.
- **Kept only as long as they count.** OpenSCRUM's own counts are stored under a hash of the address, email address or id they count, keyed with `AUTH_SECRET`, never the thing itself. Better Auth's limits on signing in and inviting keep the address, as a session does, and delete it after their window is over.
- **Going over** a limit is answered with `429 Too Many Requests`, a message that says what was limited and how long to wait, and a `Retry-After` header with the seconds to wait. Going over a [quota](#quotas) is answered with `409`, as waiting does not help there: deleting does.

The per-minute limits apply when the server runs in production, as it does from the Docker image (`NODE_ENV=production`). [`RATE_LIMITS`](#changing-a-limit) switches them on or off whatever `NODE_ENV` says. The daily caps and the quotas always apply.

## Requests

| What | Default | Counted per | Setting |
|---|---|---|---|
| Every API request | 600 a minute | Address | `RATE_LIMIT_PER_ADDRESS` |
| Every API request from someone signed in | 300 a minute | Person | `RATE_LIMIT_PER_USER` |
| Signing in with a password | 5 a minute | Address | `RATE_LIMIT_SIGN_IN` |
| Failed sign-ins in a row before the next one [has to wait](#failed-sign-ins) | 5 | Email address | `SIGN_IN_FAILURES_BEFORE_WAIT` |
| Asking how an email address signs in (the first step of the sign-in page) | 20 a minute | Address | `RATE_LIMIT_SIGN_IN_METHOD` |
| Joining a meeting as a guest | 30 in 10 minutes | Address | `RATE_LIMIT_GUEST_JOINS` |
| Guest places taken in one session | 20 in 24 hours | Address, in each session | `GUESTS_PER_ADDRESS` |
| Asking a connected tracker: listing its projects, issues and filters, and importing from it | 60 a minute | Person | `RATE_LIMIT_TRACKERS` |
| Webhook test events and redeliveries | 10 in 10 minutes | Organisation | `RATE_LIMIT_WEBHOOK_TESTS` |
| Sending invitations | 20 a minute | Address | `RATE_LIMIT_INVITATIONS` |

- The [health check](./configuration#health-check), `/api/health`, is never limited, so that a proxy asking it every few seconds is not refused.
- Someone signed in is counted on every route, their account's and signing in and out included, whether or not they are in an organisation yet.
- A request with an [API token](/features/api#rate-limit) has the token's own limit of 600 a minute, not its owner's 300.
- A path written another way, such as with `%61` for `a`, is counted as the route it reaches.
- Live meetings send their changes over their live connections, which these limits do not count. Those connections have [limits of their own](./scaling#live-connection-limits).
- Signing in has some further limits per address, which are fixed: 3 tries in 10 seconds to sign up or to change a password or email address, 3 a minute to ask for a password reset or a confirmation email, and 100 in 10 seconds for anything else under `/api/auth`.
- A browser that has already joined a session as a guest keeps its place when it joins again, rather than taking another. A session takes at most 200 guests in all.

### Failed sign-ins {#failed-sign-ins}

After 5 wrong passwords in a row for one email address, from any address, the next sign-in with it has to wait a minute, even with the right password. Each further wrong password doubles the wait, up to 15 minutes. Signing in with the right password once the wait is over clears the count; otherwise it is forgotten a day after the first failure.

Addresses without an account are counted the same way, so the wait does not say whether an account exists. Someone guessing at another person's password can make them wait at most 15 minutes at a time. Resetting the password, and signing in with Microsoft or Google, are not held up by it.

## Daily caps {#daily-caps}

| What | Hosted service | Self-hosted | Setting |
|---|---|---|---|
| Invitations one person sends | 50 a day | No cap | `INVITATIONS_PER_USER_PER_DAY` |
| Invitations one organisation sends, between all its owners and admins | 200 a day | No cap | `INVITATIONS_PER_ORGANISATION_PER_DAY` |
| Organisations one account creates | 5 a day | 5 a day | `ORGANISATIONS_PER_USER_PER_DAY` |

- **A day** is 24 hours from the first one counted.
- **Invitations are counted as they are sent.** Cancelling one does not give it back, so cancelling and sending again cannot get round the cap. One that is refused, for instance because the person is already a member, is not counted.
- The **Team page**, and the invitation step of a new organisation, say which cap was reached and in how many hours more can be sent. Addresses that were not sent stay in the form, to send later.
- Apart from these, an organisation can have at most 100 invitations waiting to be accepted at once.

## Quotas {#quotas}

| What | Hosted service | Self-hosted | Setting |
|---|---|---|---|
| Meetings in one organisation: planning sessions, retrospectives, refinement meetings, health checks and stand-ups, archived ones included | 5,000 | No quota | `MEETINGS_PER_ORGANISATION` |
| Stories in one organisation, in planning sessions and refinement meetings together | 50,000 | No quota | `STORIES_PER_ORGANISATION` |

Past a quota, nothing more of that kind can be added until some is deleted: [data retention](/features/data-retention) can delete old meetings for you.

## Changing a limit {#changing-a-limit}

Every limit is set with a whole number in its setting. `0` means no limit. Put the settings in `.env` and apply them with `docker compose up -d`, as with any other [setting](./configuration):

```bash
# An office of 200 people behind one address
RATE_LIMIT_PER_ADDRESS=2000
# Cap invitations on a self-hosted install too
INVITATIONS_PER_USER_PER_DAY=100
```

| Setting | Values | Default |
|---|---|---|
| `RATE_LIMITS` | `on` or `off` (also `true`/`false`) | On when `NODE_ENV=production`, as in the Docker image, and off otherwise |

`RATE_LIMITS=off` switches off every per-minute limit, Better Auth's on signing in included, but not the daily caps or the quotas. Keep the limits on for a server anyone can reach. Running [without Docker](./configuration#running-without-the-bundled-database), set `RATE_LIMITS=on` unless you set `NODE_ENV=production` yourself.

A value that is not a whole number stops the server at start, with a message that names the setting.

## Not yet

There is no captcha on sign-up yet. One that respects people's privacy, against accounts made by scripts, is planned for after the hosted service launches. Until then the hosted service relies on these limits, and on every new account confirming its email address.
