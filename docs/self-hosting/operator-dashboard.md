# The operator dashboard

The operator dashboard shows how an install is used and whether it is healthy, so that you do not have to query the database by hand. It works the same way on a self-hosted install and on the hosted service, apart from two sections that only make sense when many organisations share one installation.

Open the account menu and choose **Operator dashboard**. You can also reach it from **Instance settings**. Only [instance administrators](./configuration#instance-admin-emails) see the link, and the server refuses everyone else.

## What it never shows

- **No meeting content.** No story titles, cards, notes, votes, retrospective cards or action items.
- **No one person's activity.** People are only counted. Nothing says what a named person did.
- **No organisation names**, except in the list of organisations on the hosted service. A self-hosted install has one organisation and does not list it.

Every figure is counted from OpenSCRUM's own database. Nothing is sent anywhere, and nothing is added to the app to track anyone. The [recent errors](#recent-errors) are kept in the same database, never by another service. The one thing the server sends of its own accord is the [alert when errors spike](#error-alerts), to your own webhooks and administrators.

## What it shows

### Headline numbers

For the last 7 days, the last 30 days and all time, each with a small trend line:

- **Organisations**: organisations created.
- **People**: people who joined an organisation. Someone in two organisations counts once.
- **New sign-ups**: accounts created.
- **Active organisations**: organisations that held at least one meeting.
- **Meetings held**: planning poker sessions, refinements, retrospectives and health checks created. A meeting counts from the day it was created, archived or not. A meeting deleted since, by hand or by [data retention](/features/data-retention), is no longer counted.

Days and weeks are in UTC, and weeks start on Monday. "The last 7 days" is today and the six days before it. The trend lines are per day for 7 and 30 days, and per week over the last 12 weeks for all time.

### Meetings by type

The meetings created each week over the last 12 weeks, one small chart for each type. Stand-ups are not counted yet. Each chart has a table of its figures under it.

### Feature use

How many organisations use each of these, and the share of all organisations:

- teams, and planning sessions with a guest link;
- Jira Cloud, Jira Data Center and Linear connected;
- estimate write-back turned on, and organisations that have written an estimate to a tracker;
- organisations that have sent an action item to a tracker;
- API tokens and webhooks.

### Sign-up funnel (hosted service)

For the people who signed up in a period you choose (7, 30 or 90 days, or all time), how many:

1. signed up;
2. confirmed their email;
3. are in an organisation;
4. held a first meeting, meaning they created one;
5. held a meeting in a second week, meaning they created meetings in two different weeks.

Each person is counted once. Where the server sends no email, nobody confirms an address, so step 2 stays at zero.

### Health

- **Email**: whether Resend or an SMTP server is set up and the sender address, the last time an email was sent and the last error. These are kept in memory by each server instance, so they start empty when the server starts.
- **Scheduled jobs**: the latest run of each job and whether it went well. The last 100 runs of each job are kept in the database, and older ones are deleted.
- **Webhooks**: those whose deliveries are failing now, and those OpenSCRUM turned off after they kept failing.
- **Tracker connections to connect again**: connections that the tracker refused since they were last saved, or whose saved details cannot be read any more because `AUTH_SECRET` changed. Connecting again clears them.
- **Database size** and the **app version**, when the project's `package.json` has one.
- **Server instances with people in a meeting**, when [`REALTIME=postgres`](./scaling). An instance with nobody in a meeting is not counted.

### Recent errors {#recent-errors}

The errors of the last 7 days, so that you hear of a problem before people tell you about it. Errors with the same message from the same place are grouped, the most recent first, each with how many times it happened, when it was first and last seen, an example route and the release it last happened in. Open one to see its latest stack trace. When nothing went wrong, it says that no errors were recorded in 7 days.

Two kinds of error are recorded:

- **Server errors**: every request the server answered with a status of 500 or more, such as a crash or a tracker that could not be reached. A 400 or a 404, which is the request's fault, is not recorded. Nor is the 503 that the `/api/health` address answers while a server is stopping, which tells the proxy to send it nothing new: every deploy causes one. A health check that fails because the database does not answer is still recorded.
- **Browser errors**: errors in the app's pages that nothing caught, which the person's browser reports to your own server. Each page reports a message once, and the server takes at most 10 reports a minute from one address, only from your own site.

What is kept of each:

- the time, where it came from (server or browser) and the error message;
- the stack trace, shortened to 4 KB;
- for a server error, the **route pattern**, such as `/api/retrospectives/:id`, the method and the status, and who was signed in, if anyone;
- for a browser error, the page's path, with anything that looks like an id or a link's secret replaced by `:id`, and the browser's user agent;
- the release (the commit) the server was running. Images built by OpenSCRUM's release pipeline carry it; otherwise it says `dev`.

What is never kept:

- **No IP addresses.** The address is used for the limit of 10 reports a minute, in memory, and forgotten.
- **No URLs as they were asked for, no query strings and no fragments**, which can hold secrets such as invitation links.
- **Nothing from the page**: no content and nothing typed into a form.

An error message can still mention something the app was working on when it failed, so treat the list as you would the server's logs. Errors are kept for 30 days, then a daily job deletes them. Deleting an account removes the record of who was signed in from its errors.

### Instance audit log {#instance-audit-log}

An append-only record of administrative actions performed across the instance:

- **Instance settings updated:** which setting keys were changed or cleared — never the values or secrets themselves.
- **Password reset link created:** which administrator generated a one-time reset link and for which account — never the reset link or token itself.
- **Instance webhooks added or removed:** the webhook host and subscribed events — never the signing secret or full URL credentials.

Filter by actor, event type and date range, or export the filtered view as **CSV** or **JSON**. Organisation-level administrative events stay scoped to each organisation's own [audit log](/features/accounts-and-organisations#audit-log) and never appear here.

### Organisations (hosted service)

Each organisation's name, when it was created, how many members it has and when it last held a meeting. Search by name, or sort by any column. Nothing about what happens in its meetings.

## How fresh the figures are

The figures are counted when you open the page and kept in memory for five minutes, separately by each server instance, so a busy install is not counted on every visit. The **Refresh** button counts again at once. The recent errors are not kept: they are read afresh every time.

## Alerts when errors spike {#error-alerts}

So that you need not be looking at the dashboard, OpenSCRUM can tell you when many errors are [recorded](#recent-errors) within a few minutes.

| Variable | Default | Purpose |
|---|---|---|
| `ERROR_ALERT_THRESHOLD` | `20` when [`MULTI_TENANT=true`](./configuration#multi-tenant), otherwise `0` | How many errors within the window send an alert. `0` sends none. |
| `ERROR_ALERT_WINDOW_MINUTES` | `10` | How far back errors are counted, from 1 to 60 minutes. |

So the hosted service has alerts unless you turn them off, and a self-hosted install has none until you set a threshold, for example `ERROR_ALERT_THRESHOLD=20`. Restart the app after changing either. It refuses to start if one is not a whole number in its range.

The server checks once a minute. Server and browser errors both count. When there are at least as many as the threshold:

- **Email**: if [email](./configuration#email) is set up, it is sent to every address in [`INSTANCE_ADMIN_EMAILS`](./configuration#instance-admin-emails) and, on a self-hosted install, to the organisation's owners, each in their own language.
- **Webhook**: every [instance webhook](/features/webhooks) that has the `errors.spike` event ticked is told. A webhook you made before this event existed does not have it: edit the webhook in **Instance settings** and tick it.

Then **nothing more is sent for an hour**, however many errors follow. If there are still enough errors in the window after that, you are alerted again. No message is sent when the errors stop. Several instances of the app on one database send one alert between them.

An email that cannot be sent is written to the server's log and not tried again. Webhook deliveries are retried like any other.

### What an alert says

How many errors there were, on the server and in browsers, the five most frequent messages and a link to the dashboard. Of each message only the first line is sent, shortened to 200 characters, with email addresses and web addresses taken out. It can still mention something the app was working on. Browser messages come from people's browsers, so treat them as you would anything a visitor sends.

The `data` of an `errors.spike` delivery, which is signed and sent like [any other](/features/webhooks):

```json
{
  "errors": { "total": 27, "server": 24, "browser": 3 },
  "threshold": 20,
  "windowMinutes": 10,
  "topErrors": [{ "source": "server", "message": "connect ECONNREFUSED 10.0.0.5:5432", "count": 19 }],
  "dashboardUrl": "https://scrum.example.com/instance/operator"
}
```

An alert needs the server running and its database answering. For when they are not, see below.

## Knowing when the site is down

Neither the dashboard nor the [error alert](#error-alerts) can tell you that the server is down: it is the server that would have to say so. Have an outside uptime monitor, such as [UptimeRobot](https://uptimerobot.com) or [Better Stack](https://betterstack.com/uptime), request `https://your-address/api/health` every few minutes and alert you when it does not answer `200`. That address also checks that the database answers. Choose a monitor that runs somewhere other than your server, and let it fail twice before it alerts, if it offers that.

If you deploy with OpenSCRUM's GitHub release pipeline, its **Uptime** workflow (`.github/workflows/uptime.yml`) checks every 10 minutes that `DEPLOY_URL` (through its `/api/health` address) and `DOCS_URL` answer, each only when that repository variable is set. When one does not, the run fails and GitHub emails you. GitHub may start these runs some minutes late, and turns scheduled workflows off after 60 days without activity in the repository; turn it back on, or run it at once, from the repository's **Actions** tab.
