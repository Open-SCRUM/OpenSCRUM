import {
  Client,
  isHTTPResponseError,
  isNotionClientError,
  RequestTimeoutError,
  type BlockObjectRequest,
} from '@notionhq/client';
import type { NotionTarget, NotionTargetKind } from '@openscrum/shared';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.ts';
import { publisherConnections } from '../db/schema.ts';
import { fail } from '../http.ts';
import { notionOAuthApp, notionRedirectUri } from '../instance-settings.ts';
import { getOrgCrypto } from '../org-crypto.ts';
import { markdownToNotionBlocks } from './markdown.ts';
import type { PublisherCheck, SummaryPublisherAdapter } from './publisher.ts';

export type NotionAccess = {
  token: string;
  workspace: string;
  method: 'token' | 'oauth';
};

const NOTION_ID = /^[0-9a-f]{32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTION_BATCH_SIZE = 100;

const REJECTED =
  'Notion no longer accepts the saved connection. An owner or admin needs to reconnect Notion in Settings.';

/** Transport that refuses HTTP redirects so the Notion token is never sent elsewhere. */
const guardedFetch = (url: string, init?: RequestInit) => fetch(url, { ...init, redirect: 'error' });

function clientFor(token?: string) {
  return new Client({
    ...(token && { auth: token }),
    fetch: guardedFetch as never,
    timeoutMs: 15_000,
    retry: false,
  });
}

/** Runs a Notion API request and maps Notion/network failures into clean HTTP errors. */
async function notion<Result>(request: () => Promise<Result>, notFound = 'That page or database is no longer in Notion.'): Promise<Result> {
  try {
    return await request();
  } catch (error) {
    if (error instanceof RequestTimeoutError || (error instanceof Error && error.name === 'TimeoutError')) {
      fail(502, 'Could not reach Notion.');
    }
    if (isHTTPResponseError(error)) {
      if (error.code === 'unauthorized' || error.status === 401) fail(409, REJECTED);
      if (error.code === 'restricted_resource' || error.status === 403) {
        fail(403, 'The Notion connection does not have access to that page or database.');
      }
      if (error.code === 'object_not_found' || error.status === 404) fail(404, notFound);
      if (error.code === 'validation_error' || error.code === 'invalid_request' || error.status === 400) {
        const detail = error.message && error.message.length < 300 ? `: ${error.message}` : '.';
        fail(400, `Notion did not accept the request${detail}`);
      }
      if (error.code === 'rate_limited' || error.status === 429) {
        fail(502, 'Notion rate-limited the request. Try again in a moment.');
      }
      fail(502, `Notion returned an error (${error.status}).`);
    }
    if (isNotionClientError(error)) {
      fail(502, 'Could not reach Notion.');
    }
    if (error instanceof TypeError) {
      fail(502, 'Could not reach Notion.');
    }
    throw error;
  }
}

/** Runs `work` on up to `limit` items concurrently. */
async function eachLimited<Item>(items: readonly Item[], limit: number, work: (item: Item) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      await work(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// ── Connecting Notion (Internal Token & OAuth) ─────────────────────────────

/** Verifies a Notion internal integration token and returns its workspace label and stable ID. */
export async function verifyNotionToken(token: string): Promise<{ label: string; workspaceId: string }> {
  const client = clientFor(token);
  const me = await notion(
    () => client.users.me({}),
    'Notion did not recognise that integration token.',
  );
  const bot =
    me.type === 'bot' && me.bot && typeof me.bot === 'object'
      ? (me.bot as { workspace_name?: string | null; workspace_id?: string | null })
      : undefined;
  const label = bot?.workspace_name?.trim() || me.name?.trim() || 'Notion';
  const workspaceId = bot?.workspace_id?.trim() || me.id;
  return { label, workspaceId };
}

/** The Notion OAuth authorization URL. Requires `NOTION_CLIENT_ID` & `NOTION_CLIENT_SECRET`. */
export function notionAuthorizeUrl(state: string): string {
  const app = notionOAuthApp() ?? fail(404, 'Notion OAuth is not configured on this instance.');
  return `https://api.notion.com/v1/oauth/authorize?${new URLSearchParams({
    client_id: app.clientId,
    response_type: 'code',
    owner: 'user',
    redirect_uri: notionRedirectUri(),
    state,
  })}`;
}

/** Exchanges an authorization code from Notion's OAuth callback for an access token and workspace metadata. */
export async function exchangeNotionCode(code: string): Promise<{
  accessToken: string;
  refreshToken: string | null;
  label: string;
  workspaceId: string;
}> {
  const app = notionOAuthApp() ?? fail(404, 'Notion OAuth is not configured on this instance.');
  const client = clientFor();
  const response = await notion(() =>
    client.oauth.token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: notionRedirectUri(),
      client_id: app.clientId,
      client_secret: app.clientSecret,
    }),
  );
  const refreshToken =
    'refresh_token' in response && typeof response.refresh_token === 'string' ? response.refresh_token : null;
  const label = response.workspace_name?.trim() || 'Notion';
  const workspaceId = response.workspace_id || response.bot_id;
  return {
    accessToken: response.access_token,
    refreshToken,
    label,
    workspaceId,
  };
}

/** Best-effort revocation of a Notion OAuth token when disconnecting. Never throws. */
export async function revokeNotionOAuthToken(token: string): Promise<void> {
  const app = notionOAuthApp();
  if (!app) return;
  try {
    await clientFor().oauth.revoke({
      token,
      client_id: app.clientId,
      client_secret: app.clientSecret,
    });
  } catch {
    // Disconnecting still succeeds if Notion refuses or cannot be reached.
  }
}

/** Resolves the organisation's Notion connection, ready to use, or why it cannot be used. */
export async function notionFor(organizationId: string): Promise<PublisherCheck<NotionAccess>> {
  const [connection] = await db
    .select()
    .from(publisherConnections)
    .where(and(eq(publisherConnections.organizationId, organizationId), eq(publisherConnections.provider, 'notion')));
  if (!connection) return { state: 'unavailable' };

  const orgCrypto = await getOrgCrypto(organizationId);
  let token: string;
  try {
    token = orgCrypto.decryptSecret('publisher_connections.encrypted_token', connection.encryptedToken);
  } catch {
    return { state: 'reconnect', message: REJECTED };
  }
  return {
    state: 'ready',
    access: {
      token,
      workspace: connection.workspaceId,
      method: connection.method,
    },
  };
}

// ── Extracting titles & properties from Notion objects ─────────────────────

function richTextPlain(items: readonly { plain_text?: string }[] | undefined): string {
  return (items ?? [])
    .map((item) => item.plain_text ?? '')
    .join('')
    .trim();
}

function titlePropertyName(properties: Record<string, { type?: string }> | undefined, fallback: string): string {
  if (!properties) return fallback;
  for (const [name, prop] of Object.entries(properties)) {
    if (prop?.type === 'title') return name;
  }
  return fallback;
}

function titleOfNotionObject(item: Record<string, unknown>): string {
  // Databases and data sources expose a top-level `title` rich-text array.
  if (Array.isArray(item.title)) {
    const title = richTextPlain(item.title as { plain_text?: string }[]);
    if (title) return title;
  }
  // Pages store their title inside whichever property has `type === 'title'`.
  const properties = item.properties as Record<string, { type?: string; title?: { plain_text?: string }[] }> | undefined;
  if (properties) {
    for (const prop of Object.values(properties)) {
      if (prop?.type === 'title' && Array.isArray(prop.title)) {
        const title = richTextPlain(prop.title);
        if (title) return title;
      }
    }
  }
  return 'Untitled';
}

// ── Listing targets, creating & updating pages ─────────────────────────────

/** Lists pages and databases (data sources) shared with the Notion connection, sorted by title. */
export async function listNotionTargets(access: NotionAccess, query?: string): Promise<NotionTarget[]> {
  const client = clientFor(access.token);
  const targets: NotionTarget[] = [];
  const seen = new Set<string>();
  let startCursor: string | undefined;

  for (let page = 0; page < 2; page++) {
    const response = await notion(() =>
      client.search({
        ...(query?.trim() && { query: query.trim() }),
        page_size: 100,
        ...(startCursor && { start_cursor: startCursor }),
      }),
    );
    for (const raw of response.results) {
      const item = raw as unknown as Record<string, unknown>;
      const id = typeof item.id === 'string' ? item.id : undefined;
      if (!id || seen.has(id)) continue;
      if (item.archived === true || item.in_trash === true) continue;

      const object = item.object;
      let kind: NotionTargetKind | undefined;
      if (object === 'page') kind = 'page';
      else if (object === 'data_source') kind = 'data_source';
      else if (object === 'database') kind = 'database';
      if (!kind) continue;

      seen.add(id);
      targets.push({ id, kind, title: titleOfNotionObject(item) });
    }
    if (!response.has_more || !response.next_cursor) break;
    startCursor = response.next_cursor;
  }

  return targets.sort((a, b) => {
    // Databases/data sources first, then pages, each alphabetically by title.
    const aIsDb = a.kind !== 'page' ? 0 : 1;
    const bIsDb = b.kind !== 'page' ? 0 : 1;
    if (aIsDb !== bIsDb) return aIsDb - bIsDb;
    return a.title.localeCompare(b.title);
  });
}

async function retrieveActivePage(client: Client, pageId: string) {
  try {
    const page = (await client.pages.retrieve({ page_id: pageId })) as unknown as Record<string, unknown>;
    if (page.archived === true || page.in_trash === true) return undefined;
    return page;
  } catch (error) {
    if (isHTTPResponseError(error) && (error.code === 'object_not_found' || error.status === 404)) {
      return undefined;
    }
    return notion(() => Promise.reject(error));
  }
}

async function resolveDatabaseTitleProperty(
  client: Client,
  targetType: 'database' | 'data_source',
  targetId: string,
): Promise<string> {
  try {
    if (targetType === 'data_source') {
      const ds = (await client.dataSources.retrieve({ data_source_id: targetId })) as unknown as {
        properties?: Record<string, { type?: string }>;
      };
      return titlePropertyName(ds.properties, 'Name');
    }
    const dbObj = (await client.databases.retrieve({ database_id: targetId })) as unknown as {
      properties?: Record<string, { type?: string }>;
      data_sources?: { id: string }[];
    };
    if (dbObj.properties) return titlePropertyName(dbObj.properties, 'Name');
    const firstDs = dbObj.data_sources?.[0]?.id;
    if (firstDs) {
      const ds = (await client.dataSources.retrieve({ data_source_id: firstDs })) as unknown as {
        properties?: Record<string, { type?: string }>;
      };
      return titlePropertyName(ds.properties, 'Name');
    }
    return 'Name';
  } catch (error) {
    if (isHTTPResponseError(error)) return notion(() => Promise.reject(error));
    return 'Name';
  }
}

async function appendBlockBatches(client: Client, blockId: string, blocks: readonly BlockObjectRequest[]) {
  for (let offset = 0; offset < blocks.length; offset += NOTION_BATCH_SIZE) {
    const chunk = blocks.slice(offset, offset + NOTION_BATCH_SIZE);
    if (chunk.length === 0) continue;
    await notion(() =>
      client.blocks.children.append({
        block_id: blockId,
        children: chunk,
      }),
    );
  }
}

export const notionAdapter: SummaryPublisherAdapter<'notion', NotionAccess, NotionTargetKind> = {
  provider: 'notion',
  checkReady: notionFor,

  async exists(access, externalId) {
    if (!NOTION_ID.test(externalId)) return false;
    return Boolean(await retrieveActivePage(clientFor(access.token), externalId));
  },

  resolveCreateTarget(requested, fallback) {
    const targetType = requested.targetType ?? fallback?.targetType;
    const targetId = requested.targetId ?? fallback?.targetId ?? null;
    if (!targetType || !targetId || !NOTION_ID.test(targetId)) {
      fail(400, 'Choose a Notion page or database.');
    }
    return { targetType, targetId };
  },

  async create(access, { title, markdown, targetType, targetId }) {
    if (!targetId || !NOTION_ID.test(targetId)) fail(400, 'Choose a Notion page or database.');
    const client = clientFor(access.token);
    const blocks = markdownToNotionBlocks(markdown);
    const firstBatch = blocks.slice(0, NOTION_BATCH_SIZE);
    const rest = blocks.slice(NOTION_BATCH_SIZE);

    const titleProp =
      targetType === 'page'
        ? 'title'
        : await resolveDatabaseTitleProperty(client, targetType, targetId);

    const parent =
      targetType === 'page'
        ? { type: 'page_id' as const, page_id: targetId }
        : targetType === 'data_source'
          ? { type: 'data_source_id' as const, data_source_id: targetId }
          : { type: 'database_id' as const, database_id: targetId };

    const created = (await notion(() =>
      client.pages.create({
        parent,
        properties: {
          [titleProp]: {
            title: [{ type: 'text', text: { content: title } }],
          },
        },
        ...(firstBatch.length > 0 && { children: firstBatch }),
      }),
    )) as unknown as { id: string; url?: string };

    if (rest.length > 0) {
      await appendBlockBatches(client, created.id, rest);
    }

    const url = created.url || `https://www.notion.so/${created.id.replaceAll('-', '')}`;
    return { externalId: created.id, url, targetType, targetId };
  },

  async update(access, { externalId, title, markdown }) {
    const client = clientFor(access.token);
    const page = await retrieveActivePage(client, externalId);
    if (!page) fail(404, 'That page is no longer in Notion.');

    const titleProp = titlePropertyName(
      page.properties as Record<string, { type?: string }> | undefined,
      'title',
    );

    const updated = (await notion(() =>
      client.pages.update({
        page_id: externalId,
        properties: {
          [titleProp]: {
            title: [{ type: 'text', text: { content: title } }],
          },
        },
      }),
    )) as unknown as { id: string; url?: string };

    // Replace existing child blocks cleanly rather than appending duplicates.
    const existingChildIds: string[] = [];
    let cursor: string | undefined;
    for (let batch = 0; batch < 20; batch++) {
      const listed = await notion(() =>
        client.blocks.children.list({
          block_id: externalId,
          page_size: NOTION_BATCH_SIZE,
          ...(cursor && { start_cursor: cursor }),
        }),
      );
      for (const child of listed.results) {
        if ('id' in child && typeof child.id === 'string') existingChildIds.push(child.id);
      }
      if (!listed.has_more || !listed.next_cursor) break;
      cursor = listed.next_cursor;
    }

    await eachLimited(existingChildIds, 4, async (childId) => {
      try {
        await client.blocks.delete({ block_id: childId });
      } catch (error) {
        if (isHTTPResponseError(error) && (error.code === 'object_not_found' || error.status === 404)) {
          return;
        }
        return notion(() => Promise.reject(error));
      }
    });

    const blocks = markdownToNotionBlocks(markdown);
    if (blocks.length > 0) {
      await appendBlockBatches(client, externalId, blocks);
    }

    const url =
      updated.url ||
      (typeof page.url === 'string' ? page.url : `https://www.notion.so/${externalId.replaceAll('-', '')}`);
    return { externalId: updated.id || externalId, url };
  },
};
