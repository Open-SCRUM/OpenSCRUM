# Installation

This guide sets up the OpenSCRUM Community edition on your own server using Docker. It runs two containers: the OpenSCRUM app and a PostgreSQL database.

## What you need

- A machine with [Docker](https://docs.docker.com/get-docker/) and Docker Compose (included with Docker Desktop and current Docker Engine packages).
- The OpenSCRUM source code. By default Docker builds the app from source the first time you start it. A pre-built image is also published to the GitHub Container Registry as `ghcr.io/open-scrum/openscrum`; to run from it instead, add `docker-compose.image.yml` to `COMPOSE_FILE` and set `OPENSCRUM_IMAGE` in `.env`.

## 1. Get the source code

Clone the OpenSCRUM repository and move into its folder:

```bash
git clone https://github.com/Open-SCRUM/OpenSCRUM.git
```

```bash
cd OpenSCRUM
```

The remaining commands are run from this folder, which contains `docker-compose.yml`.

## 2. Create the settings file

Create a file named `.env` in that folder with at least an `AUTH_SECRET`. This is a random value used to protect sign-in sessions.

On Linux or macOS:

```bash
echo "AUTH_SECRET=$(openssl rand -base64 32)" > .env
```

On any system with Docker, you can generate a value like this and paste it into `.env` as `AUTH_SECRET=<value>`:

```bash
docker run --rm node:26-alpine node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Before the first start, also add these to `.env` if they apply to you:

```ini
# Required if people will open OpenSCRUM at anything other than http://localhost:3000
PUBLIC_URL=https://scrum.example.com

# Recommended: your own database password
POSTGRES_PASSWORD=choose-a-long-random-password
```

::: warning Set the database password before the first start
`POSTGRES_PASSWORD` is only applied when the database is first created. Changing it in `.env` later will stop the app connecting unless you also change the password inside PostgreSQL.
:::

See [Configuration](./configuration) for every setting.

## 3. Start OpenSCRUM

```bash
docker compose up -d
```

The first start takes a few minutes while the app is built. The database tables are created automatically.

OpenSCRUM is then reachable from this machine only, at `http://localhost:3000`, because it speaks plain HTTP. To put it on the internet, switch on [HTTPS](#https-on-your-own-domain) or [your own reverse proxy](#using-your-own-reverse-proxy-instead). To open port 3000 to other machines anyway, see [`APP_BIND`](./configuration#app-bind).

## 4. Set up OpenSCRUM {#first-start}

Open `http://localhost:3000` (or your `PUBLIC_URL`). Until the first account exists, every page leads to **Set up OpenSCRUM**, a short wizard with one step per screen.

### The setup code {#setup-code}

Because anyone who can reach the address could otherwise create the first account, the wizard starts by asking for a **setup code**. The server makes one each time it starts while there are no accounts, and prints it in its log:

```bash
docker compose logs app
```

Look for the line:

```text
Setup code: 4F7K-92QD  (find it again with: docker compose logs app)
```

Type the code into the first step. Capital letters and the dash do not matter.

- The code is kept in the server's memory only. Restarting the server makes a new one, so use the latest line in the log.
- It only works while there are no accounts. Once the first account exists it is forgotten, and the wizard cannot be opened again.
- It is also required by the sign-up API itself, so nobody can create the first account by skipping the wizard.
- After 10 wrong codes in 15 minutes, every code is refused for the rest of that time, even the right one. Restart the server to get a new code straight away.

### The steps

1. **Setup code.** As above.
2. **Your account and organisation.** Your name, email address and password, and the name of your organisation. You become its **owner** and an instance administrator, and sign-up then closes to everyone without an invitation. See [Accounts and organisations](/features/accounts-and-organisations#setting-up-a-new-installation). On the hosted service (`MULTI_TENANT=true`) this step creates only the operator's account, with no organisation, and the address must be one listed in [`INSTANCE_ADMIN_EMAILS`](./configuration#instance-admin-emails).
3. **Public address.** Shows [`PUBLIC_URL`](./configuration#public-url) next to the address in your browser. If they differ, links in emails and the redirects when signing in will lead to the wrong place, and the step tells you how to fix `PUBLIC_URL`.
4. **Email** (optional). Send through Resend or an SMTP server, and try it with **Send a test email**. Email lets people reset a forgotten password, confirm their email address and receive invitations by email.
5. **Sign-in with Microsoft or Google** (optional). For each, the redirect address to copy into the provider, a link to the guide, and the client ID and secret.
6. **Jira and Linear apps** (optional). The same for the **Connect** buttons. Connecting with a token always works, so this is safe to skip.
7. **Done.** A checklist of what is set up and what you skipped, each linking to its section of **Instance settings**, then **Invite your team** and **Start a planning session**.

Every optional step can be skipped with **Not now** and done later in **Instance settings**: see [Setting things up in the app](./configuration#setting-things-up-in-the-app). A setting that is already in `.env` is shown as set, and its step is skipped.

::: tip If you set up email in `.env` first
Where the server sends email, new accounts must confirm their address. After step 2 you are asked to open the link in the email; it brings you back signed in, and you can finish from **Instance settings**.
:::

::: tip Lost the code, or the log has rolled over?
Run `docker compose restart app`, then `docker compose logs app`. A restart makes a new code and does not lose anything.
:::

## HTTPS on your own domain

To put OpenSCRUM on the internet at your own address, switch on the built-in HTTPS option. It adds [Caddy](https://caddyserver.com), a web server that sits in front of OpenSCRUM, obtains a certificate for your domain from Let's Encrypt and renews it without any further work from you.

You need:

- A domain name (for example `scrum.example.com`) whose DNS record points at your server.
- Ports 80 and 443 on the server reachable from the internet. Port 80 is needed to obtain the certificate even though the site itself is served on 443.
- Docker Compose 2.24 or newer (`docker compose version` shows yours).

Then:

1. Add these two lines to `.env`, with your own address:

```ini
PUBLIC_URL=https://scrum.example.com
COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml
```

2. Start (or restart) OpenSCRUM:

```bash
docker compose up -d
```

The first start can take up to a minute while the certificate is issued. After that, open your `https://` address.

What this changes:

- Requests to `http://` are redirected to `https://`.
- OpenSCRUM is no longer reachable directly on port 3000, only through Caddy.
- Every other command in this documentation stays the same, because `COMPOSE_FILE` tells Docker Compose to include the HTTPS option each time.

::: tip On a Windows server
Separate the two file names with a semicolon instead of a colon: `COMPOSE_FILE=docker-compose.yml;docker-compose.https.yml`.
:::

### Security headers {#security-headers}

With the HTTPS option, Caddy adds these headers to every response, for the app and for any other site it serves (the documentation, the marketing site and the analytics):

| Header | What it does |
| --- | --- |
| `Strict-Transport-Security: max-age=31536000; includeSubDomains` | Once a browser has seen it, it uses only `https://` for your address, and for every address under it, for the next year, even if someone types `http://`. |
| `X-Content-Type-Options: nosniff` | Browsers treat each file as the type the server says it is, so a file can only run as a script if it is sent as one. |
| `Referrer-Policy: strict-origin-when-cross-origin` | When someone follows a link to another site, that site learns only your address, not which page they were on. |
| `Permissions-Policy` | Turns off the camera, microphone and location, which OpenSCRUM never uses. |
| `Cross-Origin-Opener-Policy: same-origin` | A page of another site that opens OpenSCRUM in a new window gets no hold on that window, and OpenSCRUM none on the windows it opens. |
| `Content-Security-Policy` | Lists what the pages may load and run (below). |

Caddy also stops sending its `Server` header, so responses do not say which web server you run.

The Content-Security-Policy lets the app load scripts, styles, fonts and images only from its own address, and connect only to its own address (the live updates included). It allows only one inline script, the one that applies your theme before the page is drawn, which it names by its hash. The app also cannot be shown inside a frame on another site, which protects against clickjacking. The result: a script that someone manages to inject into a page does not run.

::: warning HSTS lasts a year
Only turn on the HTTPS option for an address that will stay on HTTPS. A browser that has visited it refuses plain `http://` there for the next year, even after you turn the option off.

The same goes for every address under it (`includeSubDomains`): with OpenSCRUM at `scrum.example.com`, that is `anything.scrum.example.com`, not `example.com` or its other addresses. If you run OpenSCRUM at a domain's own address, such as `example.com`, every site under that domain has to be on HTTPS too. The header does not ask to be on the browsers' built-in HTTPS list ("preload"), so the year starts only once someone visits.
:::

#### Loosening the policy {#loosening-the-csp}

If you add something that puts its own code into the pages, the browser refuses it, and says so in its developer console with a message starting with *Refused to load* or *Refused to execute*. This happens, for example, with a proxy or CDN in front of Caddy that injects an analytics or monitoring script.

To allow it, edit the policy in `Caddyfile`, on the line in the `{$PUBLIC_URL}` block that starts with `import security_headers`. The text in quotes is the start of the policy, one directive per `;`:

- **A script from another address:** add the address to `script-src`, for example `script-src 'self' https://scripts.example.com 'sha256-…'`. If the script also sends data back, add the address to `connect-src` as well.
- **An inline script:** add its hash to `script-src`. The browser's console message gives the exact value to add, starting with `'sha256-`.
- **Images from another address:** add an `img-src` directive, for example `img-src 'self' https://images.example.com;`.

Then make Caddy read the file again:

```bash
docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile
```

Leave out `'unsafe-inline'` and `'unsafe-eval'` for scripts if you can: they let any injected script run again, which takes away most of the policy's protection.

The policy is in the repository's `Caddyfile`, so your change is a local change to it. `git pull` keeps it, unless the update changes `Caddyfile` too: then it stops, and `git stash`, `git pull` and `git stash pop` apply the update and put your change back on top. The `Caddyfile.docs` file has its own policy, set the same way.

### Using your own reverse proxy instead

If you already run a reverse proxy (such as nginx or Traefik), leave the HTTPS option off and point your proxy at port 3000.

- Port 3000 is published on `127.0.0.1` only, which a proxy on the same machine can reach. A proxy on another machine needs [`APP_BIND`](./configuration#app-bind) set to an address it can reach.
- The proxy must set `X-Forwarded-For` to the address it saw, and connect from an address in [`TRUSTED_PROXIES`](./configuration#trusted-proxies). The default covers a proxy on the same machine or in Docker. Otherwise every visitor seems to come from the proxy.

- Set `PUBLIC_URL` to the exact address people use, including `https://`. Sign-in is refused if it does not match.
- The proxy must forward WebSocket connections, which OpenSCRUM uses for live updates.
- The [security headers](#security-headers) come from Caddy, so your proxy does not send them. To have them, set the same headers in your proxy: `Caddyfile` has them all, with the policy the app needs.

## Outbound access

To import from Jira or Linear, the server needs outbound HTTPS access to those services, including your own Jira Data Center server if you use one. See [Network access and private certificate authorities](./configuration#network-access).

## Stopping and starting

```bash
docker compose stop
```

```bash
docker compose start
```

OpenSCRUM starts again by itself if it crashes or the server reboots, unless you stopped it yourself.

Your data is kept in a Docker volume named `db-data` and survives restarts. Running `docker compose down -v` deletes that volume and all your data.
