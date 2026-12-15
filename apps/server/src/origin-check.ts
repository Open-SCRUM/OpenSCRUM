import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hasApiToken } from './api-tokens.ts';
import { config } from './config.ts';
import { fail } from './http.ts';

// Refuses a request that would change something when a page on another site
// made the browser send it. The browser would send the person's cookies with
// it, so without this check another site could act as them: start a meeting,
// vote, or open a live meeting's WebSocket and read along.
//
// Browsers name the page a request comes from in its Origin header. They send
// it with every request that is not a GET or HEAD, and with every WebSocket,
// and a page cannot change or leave it out. So a request whose Origin is not
// PUBLIC_URL's is refused, before anything else is done with it.
//
// A request without an Origin did not come from a page, but from a script or
// a command such as curl, which has no cookies of the person's to borrow. One
// signed with an API token (as the MCP server's are) is let through whatever
// its Origin: it carries its own key rather than relying on cookies, and a
// page cannot add that header to a request to another site without the
// server's consent, which this one never gives (it answers no CORS preflight).
//
// Reads are left alone, since a page on another site cannot see what they
// answer. That includes the sign-in providers' and trackers' callbacks, which
// are links the person follows.

/** The methods that only read. Every other one changes something. */
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Whether the request asks to open a WebSocket, as live meetings do. These are GETs. */
const opensWebSocket = (request: FastifyRequest) => request.headers.upgrade?.toLowerCase() === 'websocket';

/** The origin an Origin header names, or undefined for one that names none (such as `null`). */
function originOf(header: string) {
  try {
    return new URL(header).origin;
  } catch {
    return undefined;
  }
}

/** The message for a refused request. */
export const OTHER_SITE = 'This request came from a page on another site, so it was refused.';

/** Whether the request targets a cryptographically signed external bot webhook (never uses cookies). */
const isExternalChatBotWebhook = (request: FastifyRequest) => {
  const path = request.url.split('?')[0] ?? '';
  return path.startsWith('/api/chat-bots/');
};

/**
 * Refuses, with a 403, every request that changes something or opens a
 * WebSocket when its Origin is not `publicUrl`'s. Call it before any route is
 * registered, so that the hook reaches them all.
 */
export function addOriginCheck(app: FastifyInstance, publicUrl = config.PUBLIC_URL) {
  const ours = new URL(publicUrl).origin;
  app.addHook('onRequest', async (request) => {
    if (READS.has(request.method) && !opensWebSocket(request)) return;
    if (isExternalChatBotWebhook(request)) return;
    const { origin } = request.headers;
    if (origin === undefined || hasApiToken(request)) return;
    if (originOf(origin) !== ours) fail(403, OTHER_SITE);
  });
}
