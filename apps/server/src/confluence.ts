import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { createClient } from 'confluence.js/core';
import {
  isApiError,
  isAuthError,
  isForbiddenError,
  isNetworkError,
  isNotFoundError,
  isScopeError,
  isSchemaMismatchError,
} from 'confluence.js/core';
import {
  createPage,
  getPageById,
  getPageOperations,
  getPagesInSpace,
  getSpaceOperations,
  getSpaces,
  updatePage,
} from 'confluence.js/v2';
import { z } from 'zod';
import { db } from './db/client.ts';
import { confluencePages, confluenceTeamTargets, trackerConnections } from './db/schema.ts';
import { fail } from './http.ts';
import { getOrgCrypto } from './org-crypto.ts';
import { enforce } from './rate-limits.ts';
import {
  loadSummary,
  MEETING_PATHS,
  MEETING_TYPES,
  meetingDate,
  type LoadedSummary,
  type MeetingType,
  type SummaryDocument,
  type SummaryLine,
} from './summary.ts';
import { connectedTracker } from './trackers/index.ts';
import { confluenceAccess, type ConfluenceAccess } from './trackers/jira.ts';
import { confluenceGranted } from './trackers/oauth.ts';
import { TrackerError } from './trackers/tracker.ts';

// Publishing a meeting's summary as a page in Confluence Cloud (OPE-95). It
// goes through the organisation's Jira Cloud connection, on the same Atlassian
// site: one made with OAuth needs the Confluence scopes (trackers/oauth.ts),
// one made with an API token reaches Confluence with it as it is. Everything
// is asked of Confluence with the connection's own account, so only the spaces
// and pages that account may write to can be published to. Jira Data Center
// is not supported: its Confluence is a server of its own.

// ── The page ───────────────────────────────────────────────────────────────

/** Text made safe for Confluence's storage format, which is XHTML: escaped, and without the characters XML forbids. */
const escapeXml = (text: string) =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** A line's text with its web addresses as links, as the summaries write them out in full. */
function inline(text: string) {
  return text
    .split(/(https?:\/\/[^\s()<>]+)/)
    .map((part, index) => (index % 2 === 1 ? `<a href="${escapeXml(part)}">${escapeXml(part)}</a>` : escapeXml(part)))
    .join('');
}

/**
 * A section's lines as storage format. Bullets become lists, nested as they
 * are indented; a line indented under a bullet (a story's link, a health
 * area's notes) goes in that bullet's item; any other line is a paragraph.
 */
function linesXml(lines: readonly SummaryLine[]) {
  const out: string[] = [];
  /** The depth of each list that is open, each with an item open in it. */
  const open: number[] = [];
  const close = (to: number) => {
    while (open.length > 0 && open.at(-1)! > to) {
      out.push('</li></ul>');
      open.pop();
    }
  };
  for (const line of lines) {
    if (line.bullet) {
      close(line.depth);
      if (open.at(-1) === line.depth) out.push('</li><li>');
      else {
        out.push('<ul><li>');
        open.push(line.depth);
      }
      out.push(inline(line.text));
    } else if (open.length > 0 && line.depth > open.at(-1)!) {
      out.push(`<br />${inline(line.text)}`);
    } else {
      close(-1);
      out.push(`<p>${inline(line.text)}</p>`);
    }
  }
  close(-1);
  return out.join('');
}

/** The summary as the body of a Confluence page, in its storage format. Its title is the page's own. */
export function confluenceStorage(summary: Pick<SummaryDocument, 'details' | 'sections'>) {
  const parts = [`<p><em>${escapeXml(summary.details.join(' · '))}</em></p>`];
  for (const section of summary.sections) {
    if (section.heading) parts.push(`<h2>${escapeXml(section.heading)}</h2>`);
    parts.push(linesXml(section.lines));
  }
  return parts.join('');
}

/**
 * The page's title. A space cannot have two pages with the same title, and a
 * team holds the same meeting again and again, so it says when: a stand-up's
 * title has its day already, the others are given their date.
 */
export function pageTitle(summary: Pick<LoadedSummary, 'title' | 'day' | 'locale' | 'heldAt'>) {
  const title = summary.title.slice(0, 200);
  return summary.day ? title : `${title} (${meetingDate(summary.heldAt, summary.locale)})`;
}

// ── Talking to Confluence ──────────────────────────────────────────────────

const RECONNECT =
  'Jira was connected before summaries could be published to Confluence. An owner or admin needs to connect Jira again, with write access, to publish them.';
const REJECTED =
  'Confluence no longer accepts the Jira connection. An owner or admin needs to connect Jira again.';

/** The client for Confluence on the connection's site. Redirects are refused, so its token never goes elsewhere. */
function clientFor(access: ConfluenceAccess) {
  const transport = { fetch: (url: string, init: RequestInit) => fetch(url, { ...init, redirect: 'error' }) };
  return 'cloudId' in access
    ? createClient({ auth: { type: 'oauth2', accessToken: access.accessToken, cloudId: access.cloudId }, ...transport })
    : createClient({
        host: access.siteUrl,
        auth: { type: 'basic', email: access.email, apiToken: access.token },
        ...transport,
      });
}
type Client = ReturnType<typeof clientFor>;

/** Give up on Confluence after 15 seconds. */
const timeout = () => ({ signal: AbortSignal.timeout(15_000) });

/** What Confluence said was wrong, if it said. */
function confluenceSaid(error: { body?: unknown }) {
  const body = error.body as { errors?: { title?: unknown }[]; message?: unknown } | undefined;
  const said = body?.errors?.[0]?.title ?? body?.message;
  return typeof said === 'string' && said.length < 300 ? said : undefined;
}

/**
 * Runs requests to Confluence, turning its failures into error responses.
 * `notFound` is what to say when the space or page asked for is not there, or
 * the account cannot see it, which Confluence does not tell apart.
 */
async function confluence<Result>(request: () => Promise<Result>, notFound = 'Confluence has nothing there.') {
  try {
    return await request();
  } catch (error) {
    // A token without the Confluence scopes, then one Atlassian no longer
    // accepts: consent taken back, or the account removed from the site.
    if (isScopeError(error)) fail(409, RECONNECT);
    if (isAuthError(error)) fail(409, REJECTED);
    if (isForbiddenError(error)) {
      fail(403, 'The account Jira was connected with may not do that in Confluence.');
    }
    if (isNotFoundError(error)) fail(404, notFound);
    if (isNetworkError(error) || (error instanceof Error && error.name === 'TimeoutError')) {
      fail(502, 'Could not reach Confluence.');
    }
    if (isApiError(error)) {
      const said = confluenceSaid(error);
      if (error.status === 400) fail(400, `Confluence did not accept the page${said ? `: ${said}` : '.'}`);
      fail(502, `Confluence returned an error (${error.status}).`);
    }
    if (isSchemaMismatchError(error)) fail(502, 'Confluence answered in a way OpenSCRUM does not understand.');
    throw error;
  }
}

/** Whether the connection's account may do `operation` to pages in what `operations` were permitted on. */
const permits = (found: { operations?: { operation?: string; targetType?: string }[] | null }, operation: string) =>
  (found.operations ?? []).some((entry) => entry.operation === operation && entry.targetType === 'page');

/** Whether the connection's account may add pages to a space. */
const canAddPages = async (client: Client, spaceId: string) =>
  permits(await getSpaceOperations(client, { id: Number(spaceId) }, timeout()), 'create');

/** A page as Confluence has it now, or undefined if it was deleted, trashed or archived since. */
async function currentPage(client: Client, pageId: string) {
  try {
    const page = await getPageById(client, { id: Number(pageId) }, timeout());
    return page.status === 'current' ? page : undefined;
  } catch (error) {
    if (isNotFoundError(error)) return undefined;
    return confluence(() => Promise.reject(error));
  }
}

/** The address of a page, from its link in Confluence's answer. */
const pageUrl = (access: ConfluenceAccess, page: { id?: string; _links?: { webui?: string } | null }) => {
  const path = page._links?.webui;
  return path?.startsWith('/') && !path.startsWith('//')
    ? `${access.siteUrl}/wiki${path}`
    : `${access.siteUrl}/wiki/pages/viewpage.action?pageId=${page.id}`;
};

/** Runs `work` on up to `limit` items at a time, keeping their order. */
async function eachLimited<Item, Result>(items: readonly Item[], limit: number, work: (item: Item) => Promise<Result>) {
  const results: Result[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// ── Whether summaries can be published ─────────────────────────────────────

/**
 * Whether the organisation can publish to Confluence: `ready`, or `reconnect`
 * when it has a Jira Cloud connection that has to be made again first (one
 * made with OAuth before the Confluence scopes were asked for, or one Atlassian
 * no longer accepts), or `unavailable`.
 */
export type ConfluenceState = 'ready' | 'reconnect' | 'unavailable';

/**
 * Confluence on the organisation's Jira Cloud connection, ready to use, or why
 * it cannot be. `message` says what to do about a connection to make again.
 */
export async function confluenceFor(
  organizationId: string,
): Promise<
  | { state: 'ready'; access: ConfluenceAccess }
  | { state: 'reconnect'; message: string }
  | { state: 'unavailable' }
> {
  const withoutScopes = { state: 'reconnect', message: RECONNECT } as const;
  const rejected = { state: 'reconnect', message: REJECTED } as const;
  const [connection] = await db
    .select({
      method: trackerConnections.method,
      deployment: trackerConnections.deployment,
      oauthWrite: trackerConnections.oauthWrite,
    })
    .from(trackerConnections)
    .where(and(eq(trackerConnections.organizationId, organizationId), eq(trackerConnections.provider, 'jira')));
  if (!connection || connection.deployment === 'datacenter') return { state: 'unavailable' };
  // Connected with OAuth for reading only: the Confluence scopes come with write access.
  if (connection.method === 'oauth' && !connection.oauthWrite) return withoutScopes;

  let access: ConfluenceAccess | undefined;
  try {
    const tracker = await connectedTracker(organizationId, 'jira');
    access = tracker && confluenceAccess(tracker);
  } catch (error) {
    // The refresh token was refused: consent was taken back, or the grant ran out.
    if ((error as { statusCode?: number }).statusCode === 409) return rejected;
    throw error;
  }
  if (!access) return { state: 'unavailable' };

  if ('cloudId' in access) {
    try {
      return (await confluenceGranted(access.accessToken, access.cloudId)) ? { state: 'ready', access } : withoutScopes;
    } catch (error) {
      if (error instanceof TrackerError && error.kind === 'rejected') return rejected;
      if (error instanceof TrackerError) fail(502, 'Could not reach Atlassian.');
      throw error;
    }
  }
  // An API token reaches every product its account can use: the site says whether Confluence is one.
  try {
    await getSpaces(clientFor(access), { limit: 1 }, timeout());
    return { state: 'ready', access };
  } catch (error) {
    if (isNetworkError(error) || (error instanceof Error && error.name === 'TimeoutError')) {
      fail(502, 'Could not reach Confluence.');
    }
    return { state: 'unavailable' };
  }
}

/** Confluence for the organisation of this request, or the reason it cannot be used, as an error. */
async function readyConfluence(request: FastifyRequest) {
  const found = await confluenceFor(request.org!.organizationId);
  if (found.state === 'ready') return found.access;
  return found.state === 'reconnect' ? fail(409, found.message) : fail(404, 'Confluence is not connected.');
}

// ── Publishing ─────────────────────────────────────────────────────────────

const confluenceId = z.string().regex(/^\d{1,15}$/);

export const publishSchema = z.object({
  /** The space to add the page to. Not needed once the summary has a page, which is updated where it is. */
  spaceId: confluenceId.optional(),
  /** The page to add it under, or null for the top of the space. */
  parentId: confluenceId.nullable().optional(),
});

const isAdmin = (role: string) => role === 'owner' || role === 'admin';

/**
 * Publishes a summary: updates the page it was published to before, if that
 * page is still there, or adds one to `target`. Requests for the same summary
 * wait for one another, so that publishing twice at once cannot add two pages.
 */
async function publish(
  access: ConfluenceAccess,
  where: { organizationId: string; userId: string; type: MeetingType; meetingId: string },
  summary: LoadedSummary,
  target: z.infer<typeof publishSchema>,
) {
  const client = clientFor(access);
  const title = pageTitle(summary);
  const value = confluenceStorage(summary);
  const key = `confluence:${where.organizationId}:${where.type}:${where.meetingId}:${summary.day}`;

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
    const [stored] = await tx
      .select()
      .from(confluencePages)
      .where(
        and(
          eq(confluencePages.organizationId, where.organizationId),
          eq(confluencePages.meetingType, where.type),
          eq(confluencePages.meetingId, where.meetingId),
          eq(confluencePages.day, summary.day),
          eq(confluencePages.site, access.site),
        ),
      );

    // Publishing again updates the page, where it now is, unless it was deleted.
    const existing = stored ? await currentPage(client, stored.pageId) : undefined;

    let page: Awaited<ReturnType<typeof createPage>>;
    if (existing) {
      const current = existing;
      page = await confluence(async () => {
        if (!permits(await getPageOperations(client, { id: Number(current.id) }, timeout()), 'update')) {
          fail(403, 'The account Jira was connected with may not change that page in Confluence.');
        }
        return updatePage(
          client,
          {
            id: Number(current.id),
            body: {
              id: current.id,
              status: 'current',
              title,
              body: { representation: 'storage', value },
              version: { number: (current.version?.number ?? 1) + 1, message: 'Published again from OpenSCRUM' },
            },
          },
          timeout(),
        );
      }, 'That page is no longer in Confluence.');
    } else {
      // A page deleted in Confluence since it was published, with no place chosen
      // (it was offered as one to update): made again in its space, under the
      // team's page if the team publishes to that space.
      let spaceId = target.spaceId;
      let parentId = target.parentId ?? null;
      if (!spaceId && stored) {
        spaceId = stored.spaceId;
        const [remembered] = summary.teamId
          ? await tx
              .select({ spaceId: confluenceTeamTargets.spaceId, parentId: confluenceTeamTargets.parentId })
              .from(confluenceTeamTargets)
              .where(eq(confluenceTeamTargets.teamId, summary.teamId))
          : [];
        parentId = remembered?.spaceId === spaceId ? remembered.parentId : null;
      }
      const space = spaceId ?? fail(400, 'Choose a Confluence space.');
      const under = parentId;
      page = await confluence(async () => {
        if (!(await canAddPages(client, space))) {
          fail(403, 'The account Jira was connected with may not add pages to that space.');
        }
        if (under) {
          const parent = await confluence(
            () => getPageById(client, { id: Number(under) }, timeout()),
            'That parent page is not in Confluence.',
          );
          if (parent.spaceId !== space) fail(400, 'That parent page is not in the space.');
        }
        return createPage(
          client,
          {
            body: {
              spaceId: space,
              status: 'current',
              title,
              ...(under && { parentId: under }),
              body: { representation: 'storage', value },
            },
          },
          timeout(),
        );
      }, 'That space is not in Confluence.');
      // Offered first the next time the team publishes.
      if (summary.teamId) {
        const remembered = { site: access.site, spaceId: space, parentId: under, updatedAt: new Date() };
        await tx
          .insert(confluenceTeamTargets)
          .values({ teamId: summary.teamId, organizationId: where.organizationId, ...remembered })
          .onConflictDoUpdate({ target: confluenceTeamTargets.teamId, set: remembered });
      }
    }

    const orgCrypto = await getOrgCrypto(where.organizationId);
    const url = pageUrl(access, page);
    const row = {
      site: access.site,
      pageId: String(page.id),
      spaceId: String(page.spaceId ?? existing?.spaceId ?? target.spaceId),
      url: orgCrypto.encrypt('confluence_pages.url', url),
      publishedBy: where.userId,
      publishedAt: new Date(),
    };
    await tx
      .insert(confluencePages)
      .values({
        organizationId: where.organizationId,
        meetingType: where.type,
        meetingId: where.meetingId,
        day: summary.day,
        ...row,
      })
      .onConflictDoUpdate({
        target: [
          confluencePages.organizationId,
          confluencePages.meetingType,
          confluencePages.meetingId,
          confluencePages.day,
        ],
        set: row,
      });
    return { url, updated: Boolean(existing) };
  });
}

// ── Routes ─────────────────────────────────────────────────────────────────

/** What the summary pages need to offer publishing: whether they can, where it went before, and where to offer. */
export type ConfluenceSummaryState = {
  state: ConfluenceState;
  /** The page this summary was published to, if it was. */
  page: { url: string } | null;
  /** Where the meeting's team last published, offered first. */
  target: { spaceId: string; parentId: string | null } | null;
};

/**
 * Resolves the Confluence publishing state for a meeting summary that the
 * caller has already been authorised to view. Shared with the unified
 * publishers summary endpoint.
 */
export async function confluenceSummaryState(
  organizationId: string,
  role: string,
  type: MeetingType,
  meetingId: string,
  summary: Pick<LoadedSummary, 'day' | 'teamId'>,
): Promise<ConfluenceSummaryState> {
  const found = await confluenceFor(organizationId);
  if (found.state !== 'ready') {
    // Only an owner or admin can connect Jira again, so only they are told to.
    const state = found.state === 'reconnect' && isAdmin(role) ? 'reconnect' : 'unavailable';
    return { state, page: null, target: null };
  }
  const [stored] = await db
    .select({ url: confluencePages.url, pageId: confluencePages.pageId, spaceId: confluencePages.spaceId })
    .from(confluencePages)
    .where(
      and(
        eq(confluencePages.organizationId, organizationId),
        eq(confluencePages.meetingType, type),
        eq(confluencePages.meetingId, meetingId),
        eq(confluencePages.day, summary.day),
        eq(confluencePages.site, found.access.site),
      ),
    );
  const [target] = summary.teamId
    ? await db
        .select({ spaceId: confluenceTeamTargets.spaceId, parentId: confluenceTeamTargets.parentId })
        .from(confluenceTeamTargets)
        .where(and(eq(confluenceTeamTargets.teamId, summary.teamId), eq(confluenceTeamTargets.site, found.access.site)))
    : [];
  // A page deleted in Confluence is not one to update: the summary is
  // published afresh, offered in the space its page was in.
  const orgCrypto = stored ? await getOrgCrypto(organizationId) : undefined;
  const page =
    stored && (await currentPage(clientFor(found.access), stored.pageId))
      ? { url: orgCrypto!.decrypt('confluence_pages.url', stored.url) }
      : null;
  const offered = target ?? (stored && !page ? { spaceId: stored.spaceId, parentId: null } : null);
  return { state: 'ready', page, target: offered };
}

export const confluenceRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  // Everything here needs a signed-in member of an organisation, as the summaries do.
  app.addHook('preValidation', app.requireOrg);

  // Each route asks Confluence with the organisation's connection, so it has
  // the limit per person of the other routes that ask a tracker.
  const limited = (request: FastifyRequest) => enforce(app.limits.trackerRequests, request.org!.user.id);

  // The spaces the connection's account may add pages to, by name.
  app.get('/api/confluence/spaces', async (request) => {
    await limited(request);
    const client = clientFor(await readyConfluence(request));
    const spaces = await confluence(() =>
      getSpaces(client, { status: 'current', sort: 'name', limit: 250 }, timeout()),
    );
    const listed = (spaces.results ?? []).filter((space) => space.id && space.name);
    const writable = await confluence(() => eachLimited(listed, 8, (space) => canAddPages(client, space.id!)));
    return listed
      .filter((_, index) => writable[index])
      .map((space) => ({ id: space.id!, key: space.key ?? '', name: space.name! }));
  });

  // The pages of a space, by title, to put a summary under.
  app.get<{ Params: { spaceId: string } }>('/api/confluence/spaces/:spaceId/pages', async (request) => {
    const spaceId = confluenceId.safeParse(request.params.spaceId);
    if (!spaceId.success) fail(404, 'That space is not in Confluence.');
    await limited(request);
    const client = clientFor(await readyConfluence(request));
    const pages = await confluence(
      () =>
        getPagesInSpace(
          client,
          { id: Number(spaceId.data), status: ['current'], sort: 'title', limit: 250 },
          timeout(),
        ),
      'That space is not in Confluence.',
    );
    return (pages.results ?? [])
      .filter((page) => page.id && page.title)
      .map((page) => ({ id: page.id!, title: page.title! }));
  });

  for (const type of MEETING_TYPES) {
    const path = `${MEETING_PATHS[type]}/confluence`;

    app.get<{ Params: { id: string }; Querystring: { day?: string } }>(
      path,
      async (request): Promise<ConfluenceSummaryState> => {
        const { organizationId, role } = request.org!;
        // Read first: whoever may not see the summary learns nothing about its page.
        const summary = await loadSummary(app, request, type, request.params.id, request.query.day);
        await limited(request);
        return confluenceSummaryState(organizationId, role, type, request.params.id, summary);
      },
    );

    app.post<{ Params: { id: string }; Querystring: { day?: string } }>(path, async (request) => {
      const body = publishSchema.safeParse(request.body ?? {});
      if (!body.success) fail(400, 'Choose a Confluence space, and a page in it or none.');
      const { organizationId, user } = request.org!;
      const summary = await loadSummary(app, request, type, request.params.id, request.query.day);
      await limited(request);
      const access = await readyConfluence(request);
      return publish(
        access,
        { organizationId, userId: user.id, type, meetingId: request.params.id },
        summary,
        body.data,
      );
    });
  }
};
