import assert from 'node:assert/strict';
import { afterEach, describe, mock, test } from 'node:test';

// Configure Notion & Linear OAuth apps before config is loaded.
process.env.NOTION_CLIENT_ID = 'notion-client-id';
process.env.NOTION_CLIENT_SECRET = 'notion-client-secret-value';
process.env.LINEAR_CLIENT_ID = 'linear-client-id';
process.env.LINEAR_CLIENT_SECRET = 'linear-client-secret-value';

const { createOrganisation, db, hosted, organisationWithMember, selfHosted, signUp, sql, visitor } =
  await import('./testing.ts');
const { isEncryptedValue } = await import('./org-crypto.ts');
const { markdownToNotionBlocks, summaryDocumentToMarkdown } = await import('./publishers/markdown.ts');
type Visitor = ReturnType<typeof visitor>;

const NOTION_API = 'https://api.notion.com/v1';
const LINEAR_GRAPHQL = 'https://api.linear.app/graphql';
const LINEAR_TOKEN = 'https://api.linear.app/oauth/token';

const PAGE_PARENT_ID = '11111111-1111-4111-8111-111111111111';
const DB_DATASOURCE_ID = '22222222-2222-4222-8222-222222222222';
const ARCHIVED_PAGE_ID = '33333333-3333-4333-8333-333333333333';

const LINEAR_PROJECT_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LINEAR_PROJECT_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type MockNotionPage = {
  id: string;
  url: string;
  parent: Record<string, unknown>;
  titleProp: string;
  title: string;
  archived: boolean;
  in_trash: boolean;
  blocks: { id: string; block: Record<string, unknown> }[];
};

type MockLinearDoc = {
  id: string;
  title: string;
  content: string;
  projectId: string | null;
  url: string;
  trashed: boolean;
};

/**
 * Mocks `globalThis.fetch` for both Notion REST API (`@notionhq/client`) and
 * Linear GraphQL + OAuth APIs (`@linear/sdk`), keeping full in-memory state
 * so tests verify real SDK serialization, retries, error handling and updates.
 */
function pretendServices() {
  const notionPages = new Map<string, MockNotionPage>([
    [
      PAGE_PARENT_ID,
      {
        id: PAGE_PARENT_ID,
        url: `https://www.notion.so/${PAGE_PARENT_ID.replaceAll('-', '')}`,
        parent: { type: 'workspace', workspace: true },
        titleProp: 'title',
        title: 'Engineering Notes',
        archived: false,
        in_trash: false,
        blocks: [],
      },
    ],
    [
      ARCHIVED_PAGE_ID,
      {
        id: ARCHIVED_PAGE_ID,
        url: `https://www.notion.so/${ARCHIVED_PAGE_ID.replaceAll('-', '')}`,
        parent: { type: 'workspace', workspace: true },
        titleProp: 'title',
        title: 'Old Archived Notes',
        archived: true,
        in_trash: false,
        blocks: [],
      },
    ],
  ]);

  const notionDataSources = new Map([
    [
      DB_DATASOURCE_ID,
      {
        id: DB_DATASOURCE_ID,
        title: 'Meeting Summaries DB',
        titleProp: 'Meeting Name',
      },
    ],
  ]);

  const linearDocs = new Map<string, MockLinearDoc>();
  const linearProjects = [
    { id: LINEAR_PROJECT_1, name: 'Platform Roadmap', state: 'started' },
    { id: LINEAR_PROJECT_2, name: 'Mobile App', state: 'planned' },
    { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'Old Canceled', state: 'canceled' },
  ];

  const state = {
    validNotionTokens: new Set(['ntn_valid_secret_token', 'notion-oauth-access-1']),
    revokedNotionTokens: [] as string[],
    validLinearTokens: new Set(['lin_api_valid_key', 'linear-oauth-access-1']),
    linearForbidden: false,
    notionUnauthorized: false,
    notionPageCounter: 1,
    notionBlockCounter: 1,
    linearDocCounter: 1,
  };

  const makeUuid = (prefix: string, num: number) =>
    `${prefix}-${String(num).padStart(4, '0')}-4000-8000-000000000000`;

  const formatNotionPage = (page: MockNotionPage) => ({
    object: 'page',
    id: page.id,
    url: page.url,
    archived: page.archived,
    in_trash: page.in_trash,
    parent: page.parent,
    properties: {
      [page.titleProp]: {
        id: 'title',
        type: 'title',
        title: [{ type: 'text', text: { content: page.title }, plain_text: page.title }],
      },
    },
  });

  const pretendFetch = async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    const auth = headers.get('authorization') ?? '';
    const rawBody = typeof init.body === 'string' ? init.body : init.body?.toString() ?? '';

    // ── Notion API ──────────────────────────────────────────────────────────
    if (url.href.startsWith(NOTION_API)) {
      const path = url.pathname.slice('/v1'.length);

      if (method === 'POST' && path === '/oauth/token') {
        const expectedBasic = `Basic ${Buffer.from('notion-client-id:notion-client-secret-value').toString('base64')}`;
        if (auth !== expectedBasic) {
          return Response.json({ object: 'error', status: 401, code: 'unauthorized', message: 'Invalid client' }, { status: 401 });
        }
        const body = JSON.parse(rawBody) as { code?: string };
        if (body.code !== 'notion-good-code') {
          return Response.json({ object: 'error', status: 400, code: 'invalid_grant', message: 'Bad code' }, { status: 400 });
        }
        return Response.json({
          access_token: 'notion-oauth-access-1',
          refresh_token: 'notion-oauth-refresh-1',
          token_type: 'bearer',
          bot_id: 'bot-oauth-1',
          workspace_id: 'ws-notion-oauth',
          workspace_name: 'Acme Notion OAuth',
        });
      }

      if (method === 'POST' && path === '/oauth/revoke') {
        const body = JSON.parse(rawBody) as { token?: string };
        if (body.token) state.revokedNotionTokens.push(body.token);
        return Response.json({});
      }

      const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (state.notionUnauthorized || !state.validNotionTokens.has(bearer)) {
        return Response.json(
          { object: 'error', status: 401, code: 'unauthorized', message: 'API token is invalid.' },
          { status: 401 },
        );
      }

      if (method === 'GET' && path === '/users/me') {
        return Response.json({
          object: 'user',
          id: 'bot-user-1',
          type: 'bot',
          name: 'OpenSCRUM Bot',
          bot: {
            workspace_id: 'ws-notion-token',
            workspace_name: 'Acme Notion',
          },
        });
      }

      if (method === 'POST' && path === '/search') {
        const body = rawBody ? (JSON.parse(rawBody) as { query?: string }) : {};
        const q = body.query?.toLowerCase();
        const dsResults = [...notionDataSources.values()]
          .filter((ds) => !q || ds.title.toLowerCase().includes(q))
          .map((ds) => ({
            object: 'data_source',
            id: ds.id,
            archived: false,
            in_trash: false,
            title: [{ type: 'text', text: { content: ds.title }, plain_text: ds.title }],
            properties: { [ds.titleProp]: { id: 'title', type: 'title', title: {} } },
          }));
        const pageResults = [...notionPages.values()]
          .filter((page) => !q || page.title.toLowerCase().includes(q))
          .map(formatNotionPage);
        return Response.json({
          object: 'list',
          results: [...dsResults, ...pageResults],
          has_more: false,
          next_cursor: null,
        });
      }

      let match: RegExpExecArray | null;
      if (method === 'GET' && (match = /^\/data_sources\/([^/]+)$/.exec(path))) {
        const ds = notionDataSources.get(match[1]!);
        if (!ds) {
          return Response.json(
            { object: 'error', status: 404, code: 'object_not_found', message: 'Not found' },
            { status: 404 },
          );
        }
        return Response.json({
          object: 'data_source',
          id: ds.id,
          title: [{ type: 'text', text: { content: ds.title }, plain_text: ds.title }],
          properties: { [ds.titleProp]: { id: 'title', type: 'title', title: {} } },
        });
      }

      if (method === 'POST' && path === '/pages') {
        const body = JSON.parse(rawBody) as {
          parent: { page_id?: string; data_source_id?: string; database_id?: string };
          properties: Record<string, { title?: { text?: { content?: string } }[] }>;
          children?: Record<string, unknown>[];
        };
        let titleProp = 'title';
        if (body.parent.page_id) {
          const parent = notionPages.get(body.parent.page_id);
          if (!parent || parent.archived || parent.in_trash) {
            return Response.json(
              { object: 'error', status: 404, code: 'object_not_found', message: 'Parent page not found' },
              { status: 404 },
            );
          }
        } else if (body.parent.data_source_id) {
          const ds = notionDataSources.get(body.parent.data_source_id);
          if (!ds) {
            return Response.json(
              { object: 'error', status: 404, code: 'object_not_found', message: 'Data source not found' },
              { status: 404 },
            );
          }
          titleProp = ds.titleProp;
          if (!body.properties[titleProp]) {
            return Response.json(
              { object: 'error', status: 400, code: 'validation_error', message: `Missing property ${titleProp}` },
              { status: 400 },
            );
          }
        }
        const propEntry = body.properties[titleProp];
        const title = propEntry?.title?.map((t) => t.text?.content ?? '').join('') ?? 'Untitled';
        const id = makeUuid('99999999', state.notionPageCounter++);
        const blocks = (body.children ?? []).map((block) => ({
          id: makeUuid('88888888', state.notionBlockCounter++),
          block,
        }));
        const created: MockNotionPage = {
          id,
          url: `https://www.notion.so/${id.replaceAll('-', '')}`,
          parent: body.parent,
          titleProp,
          title,
          archived: false,
          in_trash: false,
          blocks,
        };
        notionPages.set(id, created);
        return Response.json(formatNotionPage(created));
      }

      if ((match = /^\/pages\/([^/]+)$/.exec(path))) {
        const page = notionPages.get(match[1]!);
        if (!page) {
          return Response.json(
            { object: 'error', status: 404, code: 'object_not_found', message: 'Page not found' },
            { status: 404 },
          );
        }
        if (method === 'GET') return Response.json(formatNotionPage(page));
        if (method === 'PATCH') {
          const body = JSON.parse(rawBody) as {
            properties?: Record<string, { title?: { text?: { content?: string } }[] }>;
          };
          const updatedProp = body.properties?.[page.titleProp];
          if (updatedProp?.title) {
            page.title = updatedProp.title.map((t) => t.text?.content ?? '').join('');
          }
          return Response.json(formatNotionPage(page));
        }
      }

      if ((match = /^\/blocks\/([^/]+)\/children$/.exec(path))) {
        const page = notionPages.get(match[1]!);
        if (!page) {
          return Response.json(
            { object: 'error', status: 404, code: 'object_not_found', message: 'Block not found' },
            { status: 404 },
          );
        }
        if (method === 'GET') {
          return Response.json({
            object: 'list',
            results: page.blocks.map((entry) => ({ object: 'block', id: entry.id, ...entry.block })),
            has_more: false,
            next_cursor: null,
          });
        }
        if (method === 'PATCH') {
          const body = JSON.parse(rawBody) as { children: Record<string, unknown>[] };
          const added = body.children.map((block) => ({
            id: makeUuid('88888888', state.notionBlockCounter++),
            block,
          }));
          page.blocks.push(...added);
          return Response.json({
            object: 'list',
            results: added.map((entry) => ({ object: 'block', id: entry.id, ...entry.block })),
            has_more: false,
            next_cursor: null,
          });
        }
      }

      if (method === 'DELETE' && (match = /^\/blocks\/([^/]+)$/.exec(path))) {
        const blockId = match[1]!;
        for (const page of notionPages.values()) {
          const idx = page.blocks.findIndex((entry) => entry.id === blockId);
          if (idx >= 0) {
            page.blocks.splice(idx, 1);
            return Response.json({ object: 'block', id: blockId, archived: true });
          }
        }
        return Response.json(
          { object: 'error', status: 404, code: 'object_not_found', message: 'Block not found' },
          { status: 404 },
        );
      }

      return Response.json(
        { object: 'error', status: 404, code: 'object_not_found', message: `Unhandled Notion path ${path}` },
        { status: 404 },
      );
    }

    // ── Linear OAuth ────────────────────────────────────────────────────────
    if (url.href === LINEAR_TOKEN) {
      const params = Object.fromEntries(new URLSearchParams(rawBody));
      if (params.code === 'linear-code') {
        return Response.json({
          access_token: 'linear-oauth-access-1',
          refresh_token: 'linear-oauth-refresh-1',
          expires_in: 3600,
          token_type: 'Bearer',
        });
      }
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }

    // ── Linear GraphQL API ──────────────────────────────────────────────────
    if (url.href === LINEAR_GRAPHQL) {
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : auth;
      if (!state.validLinearTokens.has(token)) {
        return Response.json(
          {
            errors: [
              {
                message: 'Authentication required',
                extensions: { type: 'AuthenticationError' },
              },
            ],
          },
          { status: 401 },
        );
      }
      const { query, variables = {} } = JSON.parse(rawBody) as {
        query: string;
        variables?: Record<string, unknown>;
      };

      if (query.includes('organization')) {
        return Response.json({
          data: {
            organization: {
              id: 'org-linear-1',
              name: 'Acme Linear',
              projectStatuses: [],
            },
          },
        });
      }

      if (query.includes('linearDocumentProjects')) {
        return Response.json({
          data: { projects: { nodes: linearProjects } },
        });
      }

      if (query.includes('documentCreate')) {
        if (state.linearForbidden) {
          return Response.json(
            { errors: [{ message: 'Forbidden', extensions: { type: 'Forbidden' } }] },
            { status: 403 },
          );
        }
        const input = variables.input as { title: string; content?: string; projectId?: string };
        const id = makeUuid('dddddddd', state.linearDocCounter++);
        const doc: MockLinearDoc = {
          id,
          title: input.title,
          content: input.content ?? '',
          projectId: input.projectId ?? null,
          url: `https://linear.app/acme/document/${id}`,
          trashed: false,
        };
        linearDocs.set(id, doc);
        return Response.json({
          data: {
            documentCreate: {
              __typename: 'DocumentPayload',
              lastSyncId: 1,
              success: true,
              document: { id: doc.id },
            },
          },
        });
      }

      if (query.includes('documentUpdate')) {
        if (state.linearForbidden) {
          return Response.json(
            { errors: [{ message: 'Forbidden', extensions: { type: 'Forbidden' } }] },
            { status: 403 },
          );
        }
        const id = variables.id as string;
        const input = variables.input as { title?: string; content?: string };
        const doc = linearDocs.get(id);
        if (!doc || doc.trashed) {
          return Response.json(
            { errors: [{ message: 'Entity not found', extensions: { type: 'InvalidInput' } }] },
            { status: 200 },
          );
        }
        if (input.title !== undefined) doc.title = input.title;
        if (input.content !== undefined) doc.content = input.content;
        return Response.json({
          data: {
            documentUpdate: {
              __typename: 'DocumentPayload',
              lastSyncId: 2,
              success: true,
              document: { id: doc.id },
            },
          },
        });
      }

      if (query.includes('linearDocumentMeta') || query.includes('document(id:')) {
        const id = variables.id as string;
        const doc = linearDocs.get(id);
        if (!doc) {
          return Response.json({ data: { document: null } });
        }
        return Response.json({
          data: {
            document: {
              id: doc.id,
              url: doc.url,
              title: doc.title,
              content: doc.content,
              trashed: doc.trashed,
              archivedAt: null,
            },
          },
        });
      }

      return Response.json({ errors: [{ message: `Unhandled Linear GraphQL query: ${query.slice(0, 80)}` }] }, { status: 400 });
    }

    return new Response('', { status: 404 });
  };

  mock.method(globalThis, 'fetch', pretendFetch as typeof fetch);
  return { notionPages, notionDataSources, linearDocs, state };
}

afterEach(() => mock.restoreAll());

const post = async (call: Visitor, path: string, body?: object) => {
  const response = await call('POST', path, body);
  assert.ok(response.statusCode < 300, `${path}: ${response.statusCode} ${response.body}`);
  return response.statusCode === 204 ? undefined : response.json();
};

const put = async (call: Visitor, path: string, body?: object) => {
  const response = await call('PUT', path, body);
  assert.ok(response.statusCode < 300, `${path}: ${response.statusCode} ${response.body}`);
  return response.statusCode === 204 ? undefined : response.json();
};

async function createPlanningSession(owner: Visitor, teamId: string | null, name = 'Sprint 14') {
  const { id } = await post(owner, '/api/planning/sessions', { name });
  const base = `/api/planning/sessions/${id}`;
  if (teamId) await post(owner, `${base}/team`, { teamId });
  await post(owner, `${base}/stories`, { title: 'Support Notion publishing' });
  return base;
}

async function connectLinearOAuth(owner: Visitor, write: boolean) {
  const consent = new URL((await post(owner, '/api/trackers/linear/oauth', { write })).url);
  const back = await owner(
    'GET',
    `/api/trackers/linear/oauth/callback?${new URLSearchParams({ code: 'linear-code', state: consent.searchParams.get('state')! })}`,
  );
  assert.match(String(back.headers.location), /tracker=connected/);
}

// ── Markdown -> Notion block conversion ────────────────────────────────────

describe('markdown to Notion blocks conversion', () => {
  test('converts headings, paragraphs with inline formatting, lists, checklists, quotes, dividers, code blocks and tables', () => {
    const md = [
      '*Team: Web · Date: 26 November 2026 · 3 participants*',
      '',
      '# Main Heading',
      '## Section Heading',
      '### Sub Heading',
      '#### Deep Heading',
      '',
      'Regular text with **bold**, *italic*, ~~strike~~, `inline()`, [Linear](https://linear.app) and https://open-scrum.com.',
      '',
      '---',
      '',
      '> Key takeaway from the sprint',
      '> Second quote line',
      '',
      '- Parent bullet',
      '  - Child bullet',
      '    - Grandchild bullet',
      '      - Deeply nested flattened item',
      '',
      '1. First step',
      '2. Second step',
      '',
      '- [ ] Open action item',
      '- [x] Completed action item',
      '',
      '```ts',
      'const points = 5;',
      '```',
      '',
      '| Area | Green | Amber | Red |',
      '| --- | --- | --- | --- |',
      '| Teamwork | 4 | 1 | 0 |',
      '| Speed | 2 | 2 | 1 |',
    ].join('\n');

    const blocks = markdownToNotionBlocks(md) as unknown as Record<string, unknown>[];
    const types = blocks.map((b) => b.type);

    assert.deepEqual(types, [
      'paragraph',
      'heading_1',
      'heading_2',
      'heading_3',
      'heading_3',
      'paragraph',
      'divider',
      'quote',
      'bulleted_list_item',
      'numbered_list_item',
      'numbered_list_item',
      'to_do',
      'to_do',
      'code',
      'table',
    ]);

    // Inline annotations & links
    const richPara = (blocks[5]!.paragraph as { rich_text: Record<string, unknown>[] }).rich_text;
    assert.ok(richPara.some((r) => (r.annotations as { bold?: boolean })?.bold && (r.text as { content: string }).content === 'bold'));
    assert.ok(richPara.some((r) => (r.annotations as { italic?: boolean })?.italic && (r.text as { content: string }).content === 'italic'));
    assert.ok(richPara.some((r) => (r.annotations as { strikethrough?: boolean })?.strikethrough && (r.text as { content: string }).content === 'strike'));
    assert.ok(richPara.some((r) => (r.annotations as { code?: boolean })?.code && (r.text as { content: string }).content === 'inline()'));
    assert.ok(
      richPara.some(
        (r) =>
          (r.text as { content: string; link?: { url: string } }).content === 'Linear' &&
          (r.text as { link?: { url: string } }).link?.url === 'https://linear.app',
      ),
    );
    assert.ok(
      richPara.some(
        (r) =>
          (r.text as { content: string; link?: { url: string } }).content === 'https://open-scrum.com' &&
          (r.text as { link?: { url: string } }).link?.url === 'https://open-scrum.com',
      ),
    );

    // Nested bullets respect Notion's 2-level nesting cap by flattening depth >= 3
    const parentBullet = blocks[8]!.bulleted_list_item as {
      children: { bulleted_list_item: { children: { bulleted_list_item: { rich_text: { text: { content: string } }[] } }[] } }[];
    };
    assert.equal(parentBullet.children.length, 1);
    assert.equal(parentBullet.children[0]!.bulleted_list_item.children.length, 2);
    assert.equal(
      parentBullet.children[0]!.bulleted_list_item.children[1]!.bulleted_list_item.rich_text[0]!.text.content,
      'Deeply nested flattened item',
    );

    // Checklists
    assert.equal((blocks[11]!.to_do as { checked: boolean }).checked, false);
    assert.equal((blocks[12]!.to_do as { checked: boolean }).checked, true);

    // Code block
    assert.equal((blocks[13]!.code as { language: string }).language, 'typescript');

    // Table
    const table = blocks[14]!.table as { table_width: number; has_column_header: boolean; children: unknown[] };
    assert.equal(table.table_width, 4);
    assert.equal(table.has_column_header, true);
    assert.equal(table.children.length, 3);
  });

  test('splits text exceeding Notion 2000-character rich_text limit', () => {
    const longText = 'a'.repeat(4500);
    const blocks = markdownToNotionBlocks(longText) as unknown as {
      paragraph: { rich_text: { text: { content: string } }[] };
    }[];
    assert.equal(blocks.length, 1);
    assert.deepEqual(
      blocks[0]!.paragraph.rich_text.map((r) => r.text.content.length),
      [2000, 2000, 500],
    );
  });

  test('renders SummaryDocument cleanly to Markdown', () => {
    const md = summaryDocumentToMarkdown({
      details: ['Team: Web', 'Date: 26 November 2026', '2 participants'],
      sections: [
        {
          heading: 'Went well',
          lines: [
            { depth: 0, bullet: true, text: 'Fast CI (3 votes)' },
            { depth: 1, bullet: false, text: 'https://linear.app/acme/issue/OPE-1' },
          ],
        },
      ],
    });
    assert.equal(
      md,
      '*Team: Web · Date: 26 November 2026 · 2 participants*\n\n## Went well\n\n- Fast CI (3 votes)\n  [https://linear.app/acme/issue/OPE-1](https://linear.app/acme/issue/OPE-1)',
    );
  });
});

// ── Notion connection & publishing ─────────────────────────────────────────

describe('Notion connection and publishing', () => {
  test('connects via internal integration token with encrypted storage and enforces admin permissions', async () => {
    pretendServices();
    const { owner, member } = await organisationWithMember(selfHosted);

    assert.deepEqual((await owner('GET', '/api/publishers/notion')).json(), {
      connected: false,
      label: null,
      method: null,
      oauthAvailable: true,
    });

    // Regular member cannot connect Notion
    assert.equal((await member('PUT', '/api/publishers/notion', { token: 'ntn_valid_secret_token' })).statusCode, 403);

    // Invalid token is rejected
    assert.equal((await owner('PUT', '/api/publishers/notion', { token: 'ntn_bad_token' })).statusCode, 409);

    // Valid token connects and is encrypted at rest
    const connected = await put(owner, '/api/publishers/notion', { token: 'ntn_valid_secret_token' });
    assert.deepEqual(connected, {
      connected: true,
      label: 'Acme Notion',
      method: 'token',
      oauthAvailable: true,
    });

    const rows = await db.execute(sql`select encrypted_token, workspace_id, method from publisher_connections`);
    assert.equal(rows.length, 1);
    const storedToken = String(rows[0]!.encrypted_token);
    assert.ok(isEncryptedValue(storedToken), 'Notion token must be encrypted with per-org DEK');
    assert.ok(!storedToken.includes('ntn_valid_secret_token'));
    assert.equal(rows[0]!.workspace_id, 'ws-notion-token');

    // Member cannot disconnect
    assert.equal((await member('DELETE', '/api/publishers/notion')).statusCode, 403);
    assert.equal((await owner('DELETE', '/api/publishers/notion')).statusCode, 204);
    assert.equal((await owner('GET', '/api/publishers/notion')).json().connected, false);
  });

  test('connects Notion via OAuth and revokes token on disconnect', async () => {
    const services = pretendServices();
    const { owner, member } = await organisationWithMember(selfHosted);

    // Member cannot initiate Notion OAuth
    assert.equal((await member('POST', '/api/publishers/notion/oauth')).statusCode, 403);

    const started = await post(owner, '/api/publishers/notion/oauth');
    const authorize = new URL(started.url);
    assert.equal(authorize.origin, 'https://api.notion.com');
    assert.equal(authorize.searchParams.get('client_id'), 'notion-client-id');
    const oauthState = authorize.searchParams.get('state')!;

    // Callback completes OAuth and redirects to Settings
    const callback = await owner(
      'GET',
      `/api/publishers/notion/oauth/callback?${new URLSearchParams({ code: 'notion-good-code', state: oauthState })}`,
    );
    assert.equal(callback.statusCode, 302);
    assert.match(String(callback.headers.location), /publisher=connected&provider=notion#publishing/);

    assert.deepEqual((await owner('GET', '/api/publishers/notion')).json(), {
      connected: true,
      label: 'Acme Notion OAuth',
      method: 'oauth',
      oauthAvailable: true,
    });

    // Tokens are encrypted in the DB
    const rows = await db.execute(sql`select encrypted_token, encrypted_refresh_token from publisher_connections`);
    assert.ok(isEncryptedValue(String(rows[0]!.encrypted_token)));
    assert.ok(isEncryptedValue(String(rows[0]!.encrypted_refresh_token)));

    // Disconnect revokes OAuth token
    assert.equal((await owner('DELETE', '/api/publishers/notion')).statusCode, 204);
    assert.deepEqual(services.state.revokedNotionTokens, ['notion-oauth-access-1']);
  });

  test('lists targets, publishes under page or database, remembers team target, and updates in place without duplicates', async () => {
    const services = pretendServices();
    const { owner, member, teamId } = await (async () => {
      const people = await organisationWithMember(selfHosted);
      await put(people.owner, '/api/publishers/notion', { token: 'ntn_valid_secret_token' });
      const { id } = await post(people.owner, '/api/teams', { name: 'Web' });
      return { ...people, teamId: id as string };
    })();

    // Lists active databases & pages, excludes archived pages
    const targets = (await member('GET', '/api/publishers/notion/targets')).json();
    assert.deepEqual(targets, [
      { id: DB_DATASOURCE_ID, kind: 'data_source', title: 'Meeting Summaries DB' },
      { id: PAGE_PARENT_ID, kind: 'page', title: 'Engineering Notes' },
    ]);

    const base = await createPlanningSession(owner, teamId, 'Sprint 14');

    // Initial state
    const before = (await member('GET', `${base}/publishers`)).json();
    assert.equal(before.preferred, null);
    assert.deepEqual(before.notion, { state: 'ready', page: null, target: null });

    // Publish under a Notion database (data source) with custom title property
    const first = await post(member, `${base}/notion`, {
      targetType: 'data_source',
      targetId: DB_DATASOURCE_ID,
    });
    assert.equal(first.updated, false);
    assert.match(first.url, /^https:\/\/www\.notion\.so\//);

    const createdPages = [...services.notionPages.values()].filter((p) => p.id.startsWith('99999999'));
    assert.equal(createdPages.length, 1);
    const created = createdPages[0]!;
    assert.equal(created.titleProp, 'Meeting Name');
    assert.match(created.title, /^Sprint 14 – estimates/);
    assert.ok(created.blocks.length > 0);
    const initialBlockIds = created.blocks.map((b) => b.id);

    // URL is encrypted at rest in published_summaries
    const storedRows = await db.execute(sql`select url from published_summaries where provider = 'notion'`);
    assert.equal(storedRows.length, 1);
    assert.ok(isEncryptedValue(String(storedRows[0]!.url)));

    // Team target and preferred publisher are remembered for the next session
    const nextSession = await createPlanningSession(owner, teamId, 'Sprint 15');
    const nextState = (await owner('GET', `${nextSession}/publishers`)).json();
    assert.equal(nextState.preferred, 'notion');
    assert.deepEqual(nextState.notion, {
      state: 'ready',
      page: null,
      target: { targetType: 'data_source', targetId: DB_DATASOURCE_ID },
    });

    // Re-publish updates existing page in place (replaces blocks, no duplicate page)
    await post(owner, `${base}/stories`, { title: 'Add Linear Documents' });
    const again = await post(member, `${base}/notion`, {});
    assert.deepEqual(again, { url: first.url, updated: true });

    const pagesAfterUpdate = [...services.notionPages.values()].filter((p) => p.id.startsWith('99999999'));
    assert.equal(pagesAfterUpdate.length, 1);
    // Old blocks were removed and replaced with fresh ones containing the new story
    assert.ok(!created.blocks.some((b) => initialBlockIds.includes(b.id)));
    assert.match(JSON.stringify(created.blocks), /Add Linear Documents/);

    // If the page is trashed in Notion, publishing again recreates it using the remembered team target
    created.in_trash = true;
    const stateAfterTrash = (await member('GET', `${base}/notion`)).json();
    assert.deepEqual(stateAfterTrash, {
      state: 'ready',
      page: null,
      target: { targetType: 'data_source', targetId: DB_DATASOURCE_ID },
    });
    const recreated = await post(member, `${base}/notion`, {});
    assert.equal(recreated.updated, false);
    assert.notEqual(recreated.url, first.url);
  });

  test('concurrent Notion publishes create only one page', async () => {
    const services = pretendServices();
    const { owner, member } = await organisationWithMember(selfHosted);
    await put(owner, '/api/publishers/notion', { token: 'ntn_valid_secret_token' });
    const base = await createPlanningSession(owner, null, 'Concurrent Notion');

    const results = await Promise.all([
      owner('POST', `${base}/notion`, { targetType: 'page', targetId: PAGE_PARENT_ID }),
      member('POST', `${base}/notion`, { targetType: 'page', targetId: PAGE_PARENT_ID }),
    ]);
    assert.deepEqual(
      results.map((r) => r.statusCode),
      [200, 200],
    );
    assert.deepEqual(
      results.map((r) => r.json().updated).sort(),
      [false, true],
    );
    const createdPages = [...services.notionPages.values()].filter((p) => p.id.startsWith('99999999'));
    assert.equal(createdPages.length, 1);
  });

  test('enforces summary visibility permissions across organisations and supports standup days', async () => {
    pretendServices();
    const { owner } = await organisationWithMember(selfHosted);
    await put(owner, '/api/publishers/notion', { token: 'ntn_valid_secret_token' });

    const { id: standupId } = await post(owner, '/api/standups', { name: 'Daily Sync' });
    const standupBase = `/api/standups/${standupId}`;
    // Opening the stand-up creates today's day; seed an earlier day so we verify one page per day.
    const todayState = (await owner('GET', standupBase)).json() as { day: string };
    assert.ok(todayState.day);
    const otherDay = todayState.day === '2026-11-26' ? '2026-11-27' : '2026-11-26';
    await db.execute(
      sql`insert into standup_days (organization_id, standup_id, day, questions, shuffle_seed)
          select organization_id, standup_id, ${otherDay}, questions, shuffle_seed
          from standup_days where standup_id = ${standupId} limit 1`,
    );

    // Publish two different days to Notion — each day gets its own page
    const day1 = await post(owner, `${standupBase}/notion?day=${todayState.day}`, {
      targetType: 'page',
      targetId: PAGE_PARENT_ID,
    });
    const day2 = await post(owner, `${standupBase}/notion?day=${otherDay}`, {
      targetType: 'page',
      targetId: PAGE_PARENT_ID,
    });
    assert.equal(day1.updated, false);
    assert.equal(day2.updated, false);
    assert.notEqual(day1.url, day2.url);

    // Stranger in another organisation gets 404
    const stranger = visitor(hosted);
    await signUp(stranger, 'stranger@example.com');
    await createOrganisation(stranger, 'Other');
    assert.equal((await stranger('GET', `${standupBase}/notion`)).statusCode, 404);
    assert.equal((await stranger('POST', `${standupBase}/notion`, { targetType: 'page', targetId: PAGE_PARENT_ID })).statusCode, 404);
    assert.equal((await visitor(selfHosted)('GET', '/api/publishers/notion/targets')).statusCode, 401);
  });
});

// ── Linear Documents publishing ────────────────────────────────────────────

describe('Linear Documents publishing', () => {
  test('publishes to a Linear project, updates in place without duplicates, and remembers team project', async () => {
    const services = pretendServices();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connectLinearOAuth(owner, true);
    const { id: teamId } = await post(owner, '/api/teams', { name: 'Core' });
    const base = await createPlanningSession(owner, teamId, 'Sprint 20');

    // Projects exclude canceled ones and are sorted alphabetically
    const projects = (await member('GET', '/api/publishers/linear/projects')).json();
    assert.deepEqual(projects, [
      { id: LINEAR_PROJECT_2, name: 'Mobile App' },
      { id: LINEAR_PROJECT_1, name: 'Platform Roadmap' },
    ]);

    const first = await post(member, `${base}/linear-document`, {
      targetType: 'project',
      targetId: LINEAR_PROJECT_1,
    });
    assert.equal(first.updated, false);
    assert.match(first.url, /^https:\/\/linear\.app\/acme\/document\//);
    assert.equal(services.linearDocs.size, 1);

    const [doc] = [...services.linearDocs.values()];
    assert.equal(doc!.projectId, LINEAR_PROJECT_1);
    assert.match(doc!.title, /^Sprint 20 – estimates/);
    assert.match(doc!.content, /Support Notion publishing/);
    assert.match(doc!.content, /Team: Core/);

    // URL is encrypted at rest
    const storedRows = await db.execute(sql`select url from published_summaries where provider = 'linear'`);
    assert.equal(storedRows.length, 1);
    assert.ok(isEncryptedValue(String(storedRows[0]!.url)));

    // Team target & preferred publisher are remembered
    const nextSession = await createPlanningSession(owner, teamId, 'Sprint 21');
    const nextState = (await owner('GET', `${nextSession}/publishers`)).json();
    assert.equal(nextState.preferred, 'linear');
    assert.deepEqual(nextState.linear, {
      state: 'ready',
      document: null,
      target: { targetType: 'project', targetId: LINEAR_PROJECT_1 },
    });

    // Re-publish updates existing document in place without creating duplicates
    await post(owner, `${base}/stories`, { title: 'Refine velocity chart' });
    const again = await post(member, `${base}/linear-document`, {});
    assert.deepEqual(again, { url: first.url, updated: true });
    assert.equal(services.linearDocs.size, 1);
    assert.match(doc!.content, /Refine velocity chart/);

    // If trashed in Linear, re-publish recreates it under the team's remembered project
    doc!.trashed = true;
    const afterTrash = (await member('GET', `${base}/linear-document`)).json();
    assert.deepEqual(afterTrash, {
      state: 'ready',
      document: null,
      target: { targetType: 'project', targetId: LINEAR_PROJECT_1 },
    });
    const recreated = await post(member, `${base}/linear-document`, {});
    assert.equal(recreated.updated, false);
    assert.notEqual(recreated.url, first.url);
    assert.equal(services.linearDocs.size, 2);
  });

  test('supports workspace-level Linear Documents and API key connections', async () => {
    const services = pretendServices();
    const { owner } = await organisationWithMember(selfHosted);
    await put(owner, '/api/trackers/linear', { token: 'lin_api_valid_key' });
    const base = await createPlanningSession(owner, null, 'Workspace Review');

    const created = await post(owner, `${base}/linear-document`, {
      targetType: 'workspace',
      targetId: null,
    });
    assert.equal(created.updated, false);
    const [doc] = [...services.linearDocs.values()];
    assert.equal(doc!.projectId, null);
  });

  test('read-only Linear OAuth tells owner to reconnect and blocks publishing with 409', async () => {
    pretendServices();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connectLinearOAuth(owner, false);
    const base = await createPlanningSession(owner, null, 'Read-only Linear');

    assert.deepEqual((await owner('GET', `${base}/linear-document`)).json(), {
      state: 'reconnect',
      document: null,
      target: null,
    });
    assert.deepEqual((await member('GET', `${base}/linear-document`)).json(), {
      state: 'unavailable',
      document: null,
      target: null,
    });

    const refused = await owner('POST', `${base}/linear-document`, { targetType: 'workspace', targetId: null });
    assert.equal(refused.statusCode, 409);
    assert.match(refused.json().message, /write access/);
  });

  test('concurrent Linear Document publishes create only one document', async () => {
    const services = pretendServices();
    const { owner, member } = await organisationWithMember(selfHosted);
    await connectLinearOAuth(owner, true);
    const base = await createPlanningSession(owner, null, 'Concurrent Linear');

    const results = await Promise.all([
      owner('POST', `${base}/linear-document`, { targetType: 'workspace', targetId: null }),
      member('POST', `${base}/linear-document`, { targetType: 'workspace', targetId: null }),
    ]);
    assert.deepEqual(
      results.map((r) => r.statusCode),
      [200, 200],
    );
    assert.deepEqual(
      results.map((r) => r.json().updated).sort(),
      [false, true],
    );
    assert.equal(services.linearDocs.size, 1);
  });

  test('without Linear connected, Linear Documents is unavailable', async () => {
    pretendServices();
    const { owner } = await organisationWithMember(selfHosted);
    const base = await createPlanningSession(owner, null, 'No Linear');

    assert.deepEqual((await owner('GET', `${base}/linear-document`)).json(), {
      state: 'unavailable',
      document: null,
      target: null,
    });
    assert.equal((await owner('GET', '/api/publishers/linear/projects')).statusCode, 404);
  });

  test('exposes Notion OAuth redirect URL in instance settings', async () => {
    pretendServices();
    const { owner } = await organisationWithMember(selfHosted);
    const settings = (await owner('GET', '/api/instance/settings')).json();
    assert.deepEqual(settings.redirectUrls.notion, [
      `${settings.publicUrl}/api/publishers/notion/oauth/callback`,
    ]);
  });
});
