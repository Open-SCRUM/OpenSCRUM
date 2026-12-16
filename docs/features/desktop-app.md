# Desktop app

Teams often keep their SCRUM meetings open all day beside Jira or Linear. The standalone OpenSCRUM desktop app for **Windows, macOS and Linux** (built with Tauri) gives OpenSCRUM its own window and dock/taskbar icon, native desktop notifications, and clean system-browser sign-in — without a browser tab getting lost.

## How it works

Instead of bundling a separate copy of the frontend, the desktop app connects directly to the OpenSCRUM server you choose and loads that instance's own web app. That means:

- Your desktop app is always on the exact same version as your OpenSCRUM server.
- Session cookies, Content-Security-Policy headers, organisation themes and live WebSockets work identically to the browser.
- Both the hosted service and self-hosted Community installations are supported out of the box.

## Choosing and switching servers

- **Hosted service (default):** On first launch, `https://app.open-scrum.com` is offered as the default one-click option.
- **Self-hosted server:** Enter any HTTPS server address (for example `https://scrum.example.com`). Plain HTTP is refused for remote addresses and allowed only for `http://localhost`, `http://127.0.0.1`, or `http://[::1]` during local development.
- **Switching servers:** Your chosen server and recent server list are remembered per computer. Switch servers at any time from:
  - The app menu bar (**OpenSCRUM → Switch Server…**, `Cmd/Ctrl+Shift+S`),
  - The **Switch server** item in your account menu or under **Account**, or
  - The **Switch server** link at the bottom of the sign-in screen.

## Sign-in, SSO and OAuth via system browser

- **Email and password:** Works directly inside the desktop window.
- **Microsoft, Google and custom OIDC SSO:** Because identity providers block or warn inside embedded web views, choosing an SSO provider opens your system browser to finish signing in.
- **One-time desktop handoff (`openscrum://`):** Once sign-in completes in your browser, your OpenSCRUM server calls `GET /api/desktop/authorize` to mint a cryptographically random, single-use handoff code (stored only as a SHA-256 hash with a 60-second expiry) and redirects to `openscrum://auth/callback?code=...&origin=...`. The desktop app verifies that `origin` matches your configured server and exchanges the code once through `POST /api/desktop/exchange` to receive a standard Better Auth session cookie directly inside the desktop window.
- **Tracker, publisher and directory OAuth:** Connecting Jira, Linear, GitHub, Azure DevOps, GitLab, Notion, Microsoft Entra ID or Google Workspace from **Settings** also hands off cleanly to your system browser and returns to the desktop app through `openscrum://open`.

No extra server environment variables are required: any OpenSCRUM server with this version or newer supports desktop handoff automatically.

## Native notifications

When running inside the desktop app, a **Desktop notifications** section appears under **Account** (hidden for regular browser users). Notifications are opt-in and stored locally on that computer, with individual switches for:

- **Meeting started:** Alerts you when a live meeting begins in one of your teams or your organisation.
- **Async session closing soon:** Alerts you once when an open async planning, retrospective, health check or refinement session has 30 minutes or less remaining.
- **Your turn in stand-up:** Alerts you when a live daily stand-up advances to your turn to speak.

Use **Send test notification** under **Account** to verify operating-system notification permissions.

## External links

Links to external tools — including Jira, Linear, GitHub, GitLab, Azure DevOps, Notion, documentation and support email addresses — open in your system browser instead of replacing the OpenSCRUM window.

## Downloads & auto-updates

Installers for Windows (`.exe` / `.msi`), macOS (Apple Silicon & Intel `.dmg`), and Linux (`.AppImage` / `.deb`) are hosted at [downloads.open-scrum.com](https://downloads.open-scrum.com) — also linked from your account menu and **Account** page when using the web app in a browser. Signed desktop releases check `https://downloads.open-scrum.com/latest.json` for updates automatically, and you can also trigger a manual check from **OpenSCRUM → Check for Updates…** or from the server picker screen.
