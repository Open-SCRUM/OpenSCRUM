import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { OpenScrumError, type OpenScrumClient } from './client.ts';

/** The most stories one call may add, so a runaway request cannot flood a session. */
const MAX_STORIES = 50;

const id = (what: string) => z.uuid().describe(`The id of the ${what}, as the list tool shows it.`);

const archived = z
  .boolean()
  .optional()
  .describe('Set to true to list archived ones instead of the ones in use.');

const readOnly = { readOnlyHint: true, openWorldHint: false } as const;
const changes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

/** The scope sentence added to every tool that changes something. */
const NEEDS_WRITE = 'Needs a token that can read and write; a read only token is refused.';

const json = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
});

const text = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }] });

/** Runs a tool and turns a failure into an error result the assistant can read and act on. */
async function run(work: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await work();
  } catch (error) {
    // Only our own messages are shown: they never contain the token. Anything else is hidden.
    const message = error instanceof OpenScrumError ? error.message : 'Something went wrong talking to OpenSCRUM.';
    return { isError: true, content: [{ type: 'text', text: message }] };
  }
}

const query = (archivedOnly: boolean | undefined) => (archivedOnly ? '?archived=true' : '');

/** Builds the MCP server, with every tool talking to OpenSCRUM through `client`. */
export function createServer(client: OpenScrumClient): McpServer {
  const server = new McpServer({ name: 'openscrum', version: '0.1.0' });

  server.registerTool(
    'list_planning_sessions',
    {
      title: 'List planning sessions',
      description:
        'List the planning poker sessions in the token’s organisation, newest first: each one’s id, name and dates. Use it to find the id the other planning tools need.',
      inputSchema: { archived },
      annotations: readOnly,
    },
    ({ archived: archivedOnly }) =>
      run(async () => json(await client.get(`/api/planning/sessions${query(archivedOnly)}`))),
  );

  server.registerTool(
    'list_retrospectives',
    {
      title: 'List retrospectives',
      description:
        'List the retrospectives in the token’s organisation, newest first: each one’s id, name and phase. Use it to find the id the other retrospective tools need.',
      inputSchema: { archived },
      annotations: readOnly,
    },
    ({ archived: archivedOnly }) =>
      run(async () => json(await client.get(`/api/retrospectives${query(archivedOnly)}`))),
  );

  server.registerTool(
    'list_refinement_meetings',
    {
      title: 'List refinement meetings',
      description:
        'List the refinement meetings in the token’s organisation, newest first: each one’s id, name and dates.',
      inputSchema: { archived },
      annotations: readOnly,
    },
    ({ archived: archivedOnly }) =>
      run(async () => json(await client.get(`/api/refinements${query(archivedOnly)}`))),
  );

  server.registerTool(
    'get_planning_session_summary',
    {
      title: 'Get a planning session’s summary',
      description:
        'Read a planning poker session’s summary: its name, a row for each story with its agreed estimate and how the votes spread, the total, and the titles of stories that have no estimate yet.',
      inputSchema: { sessionId: id('planning session') },
      annotations: readOnly,
    },
    ({ sessionId }) => run(async () => json(await client.get(`/api/planning/sessions/${sessionId}/summary`))),
  );

  server.registerTool(
    'get_retrospective_action_items',
    {
      title: 'Get a retrospective’s action items',
      description:
        'Read the action items of a retrospective: each one’s id, title, owner and whether it is done. Also gives the unfinished action items of the retrospective before it, which the team checks on first.',
      inputSchema: { retrospectiveId: id('retrospective') },
      annotations: readOnly,
    },
    ({ retrospectiveId }) =>
      run(async () => {
        const retrospective = (await client.get(`/api/retrospectives/${retrospectiveId}`)) as {
          name: string;
          phase: string;
          actions: unknown[];
          previous: { name: string; actions: unknown[] } | null;
        };
        return json({
          name: retrospective.name,
          phase: retrospective.phase,
          actions: retrospective.actions,
          previous: retrospective.previous,
        });
      }),
  );

  server.registerTool(
    'create_planning_session',
    {
      title: 'Create a planning session',
      description: `Start a new planning poker session and return its id. Add stories to it with add_stories. ${NEEDS_WRITE}`,
      inputSchema: {
        name: z.string().trim().min(1).max(100).describe('The session’s name, for example “Sprint 42”.'),
        cards: z
          .array(z.string().max(100))
          .max(100)
          .optional()
          .describe(
            'The cards to vote with, for example ["1", "2", "3", "5", "8"]. Leave it out for the organisation’s default cards.',
          ),
      },
      annotations: changes,
    },
    ({ name, cards }) =>
      run(async () => json(await client.post('/api/planning/sessions', { name, ...(cards && { cards }) }))),
  );

  server.registerTool(
    'add_stories',
    {
      title: 'Add stories to a planning session',
      description: `Add stories to a planning session, in the order given, after the ones already there. Each needs a title and may have a description. At most ${MAX_STORIES} at a time. ${NEEDS_WRITE}`,
      inputSchema: {
        sessionId: id('planning session'),
        stories: z
          .array(
            z.object({
              title: z.string().trim().min(1).max(200).describe('The story’s title.'),
              description: z.string().max(20000).optional().describe('More detail, such as acceptance criteria.'),
            }),
          )
          .min(1)
          .max(MAX_STORIES),
      },
      annotations: changes,
    },
    ({ sessionId, stories }) =>
      run(async () => {
        // One at a time, so the order is kept and a failure says how far it got.
        let added = 0;
        for (const story of stories) {
          try {
            await client.post(`/api/planning/sessions/${sessionId}/stories`, story);
          } catch (error) {
            if (added === 0 || !(error instanceof OpenScrumError)) throw error;
            throw new OpenScrumError(`Added ${added} of ${stories.length} stories, then: ${error.message}`);
          }
          added += 1;
        }
        return text(`Added ${added} ${added === 1 ? 'story' : 'stories'} to the session.`);
      }),
  );

  server.registerTool(
    'create_action_item',
    {
      title: 'Create a retrospective action item',
      description: `Add an action item to a retrospective. OpenSCRUM only accepts action items once the retrospective has reached its discussion step, and refuses them on an archived one. ${NEEDS_WRITE}`,
      inputSchema: {
        retrospectiveId: id('retrospective'),
        title: z.string().trim().min(1).max(200).describe('What is to be done.'),
        ownerId: z
          .uuid()
          .optional()
          .describe(
            'The user id of the person who owns it, who must be in the organisation. Leave it out for no owner.',
          ),
      },
      annotations: changes,
    },
    ({ retrospectiveId, title, ownerId }) =>
      run(async () => {
        await client.post(`/api/retrospectives/${retrospectiveId}/actions`, { title, ...(ownerId && { ownerId }) });
        return text(`Added the action item “${title}”.`);
      }),
  );

  return server;
}
