import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  addRefinementStorySchema,
  addRetroActionSchema,
  addRetroCardSchema,
  addStorySchema,
  addStoriesSchema,
  createInTrackerSchema,
  createRefinementSchema,
  createRetrospectiveSchema,
  createSessionSchema,
  describeStorySchema,
  estimateSchema,
  markRetroActionSchema,
  refinementNotesSchema,
  refinementOutcomeSchema,
  renameStorySchema,
  retroVoteSchema,
  RETRO_PHASES,
  selectRefinementStorySchema,
  selectStorySchema,
  storyLabelsSchema,
  voteSchema,
} from '@openscrum/shared';
import { z } from 'zod';
import { API_RATE_LIMIT } from './api-tokens.ts';

// The public description of the REST API, as an OpenAPI 3.1 document. The
// request bodies come straight from the zod schemas the server checks them
// with, so they cannot drift; the routes are listed here. `openapi.test.ts`
// checks that every route listed exists and that docs/public/openapi.json is
// up to date. To update the file after a change, run:
//   node --env-file=.env apps/server/src/openapi.ts

type Method = 'get' | 'post' | 'delete';

type Route = {
  method: Method;
  path: string;
  summary: string;
  tag: string;
  /** The request body, checked by the server with this schema. */
  body?: z.ZodType;
  /** Query parameters, as [name, description]. */
  query?: [string, string][];
  /** What a successful response is, if it is not an empty 204. */
  returns?: string;
  /** 'text/csv' for downloads. */
  contentType?: string;
};

const PLANNING = 'Planning poker';
const RETROSPECTIVES = 'Retrospectives';
const REFINEMENT = 'Refinement';

const planning = (path: string) => `/api/planning/sessions${path}`;

// Sending stories back to their trackers, the same in both meetings.
const LABEL_QUERY: [string, string][] = [
  ['provider', 'For a typed-in story: `jira`, `linear`, `github`, `azure` or `gitlab`. An imported story’s is its own.'],
  ['project', 'For a typed-in story: the Linear team, Jira project, GitHub repository, Azure DevOps project/team or GitLab project it would be created in. Defaults to the team’s tracker default, else the organisation’s.'],
];
const LABELS_RETURNED =
  'The labels: `provider`, `labels`, and `freeText`, true for Jira, whose labels can be typed in. A Linear story can only have its team’s.';
const SYNC_RETURNED =
  'The story’s link to its issue, what was changed here and not sent (`unsent`), when it was last sent, the last error, and the trackers connected with write access with where a new issue goes.';
const SENT_RETURNED =
  'Where the story stands after sending. Only what changed is sent, and the issue is read again first: if it changed in the tracker since it was last read or refreshed, nothing is written and `error` says what changed. The tracker’s refusals are in `error` too, and kept on the story. The host only, in a hosted meeting; the connection needs write access.';
const CREATED_RETURNED =
  'Where the story stands, linked to the new issue. The issue goes where the request says, or the team’s tracker default, else the organisation’s. It is only ever created once, however many requests arrive together.';
const retrospectives = (path: string) => `/api/retrospectives${path}`;
const refinements = (path: string) => `/api/refinements${path}`;

const routes: Route[] = [
  // Planning poker
  { method: 'get', path: planning(''), summary: 'List planning sessions', tag: PLANNING, query: [['archived', 'Set to `true` to list archived sessions instead.']], returns: 'The sessions: id, name, createdAt and archivedAt.' },
  { method: 'post', path: planning(''), summary: 'Start a planning session', tag: PLANNING, body: createSessionSchema, returns: 'The new session’s `id`.' },
  { method: 'get', path: planning('/{id}'), summary: 'Get a session with its stories, votes and estimates', tag: PLANNING, returns: 'The session as people see it: its cards, its stories with their estimates, and the current story. Votes are only included once revealed, apart from the token owner’s own.' },
  { method: 'delete', path: planning('/{id}'), summary: 'Delete a session', tag: PLANNING },
  { method: 'get', path: planning('/{id}/summary'), summary: 'Get a session’s summary', tag: PLANNING, returns: 'The name, a row per story with its estimate and how the votes spread, the total, and the titles of stories without an estimate.' },
  { method: 'get', path: planning('/{id}/summary.csv'), summary: 'Download a session’s summary as CSV', tag: PLANNING, returns: 'The summary as CSV.', contentType: 'text/csv' },
  { method: 'post', path: planning('/{id}/archive'), summary: 'Archive a session', tag: PLANNING },
  { method: 'post', path: planning('/{id}/restore'), summary: 'Restore an archived session', tag: PLANNING },
  { method: 'post', path: planning('/{id}/stories'), summary: 'Add a story', tag: PLANNING, body: addStorySchema },
  { method: 'post', path: planning('/{id}/stories/bulk'), summary: 'Add many stories at once', tag: PLANNING, body: addStoriesSchema },
  { method: 'post', path: planning('/{id}/stories/{storyId}/title'), summary: 'Change a story’s title', tag: PLANNING, body: renameStorySchema },
  { method: 'post', path: planning('/{id}/stories/{storyId}/description'), summary: 'Change a story’s description', tag: PLANNING, body: describeStorySchema },
  { method: 'post', path: planning('/{id}/stories/{storyId}/labels'), summary: 'Change a story’s labels', tag: PLANNING, body: storyLabelsSchema },
  { method: 'get', path: planning('/{id}/stories/{storyId}/labels'), summary: 'List the labels a story can be given', tag: PLANNING, query: LABEL_QUERY, returns: LABELS_RETURNED },
  { method: 'get', path: planning('/{id}/stories/{storyId}/tracker'), summary: 'Get where a story stands with its tracker', tag: PLANNING, returns: SYNC_RETURNED },
  { method: 'post', path: planning('/{id}/stories/{storyId}/send'), summary: 'Send a story’s changes to its issue', tag: PLANNING, returns: SENT_RETURNED },
  { method: 'post', path: planning('/{id}/stories/{storyId}/create-issue'), summary: 'Create a typed-in story as an issue in a tracker', tag: PLANNING, body: createInTrackerSchema, returns: CREATED_RETURNED },
  { method: 'delete', path: planning('/{id}/stories/{storyId}'), summary: 'Delete a story', tag: PLANNING },
  { method: 'post', path: planning('/{id}/current-story'), summary: 'Choose the story being estimated', tag: PLANNING, body: selectStorySchema },
  { method: 'post', path: planning('/{id}/next-story'), summary: 'Move on to the next story without an estimate', tag: PLANNING },
  { method: 'post', path: planning('/{id}/vote'), summary: 'Vote on the current story as the token’s owner', tag: PLANNING, body: voteSchema },
  { method: 'post', path: planning('/{id}/reveal'), summary: 'Reveal the votes on the current story', tag: PLANNING },
  { method: 'post', path: planning('/{id}/reset'), summary: 'Clear the votes and vote again', tag: PLANNING },
  { method: 'post', path: planning('/{id}/estimate'), summary: 'Save the agreed estimate of the current story', tag: PLANNING, body: estimateSchema },

  // Retrospectives
  { method: 'get', path: retrospectives(''), summary: 'List retrospectives', tag: RETROSPECTIVES, returns: 'The retrospectives: id, name, phase and createdAt.' },
  { method: 'post', path: retrospectives(''), summary: 'Start a retrospective', tag: RETROSPECTIVES, body: createRetrospectiveSchema, returns: 'The new retrospective’s `id`.' },
  { method: 'get', path: retrospectives('/{id}'), summary: 'Get a retrospective with its cards, groups, votes and action items', tag: RETROSPECTIVES, returns: 'The retrospective as people see it. Other people’s cards are only included once they are revealed.' },
  { method: 'post', path: retrospectives('/{id}/next'), summary: 'Move the retrospective on to its next phase', tag: RETROSPECTIVES, body: z.object({ from: z.enum(RETRO_PHASES) }) },
  { method: 'post', path: retrospectives('/{id}/cards'), summary: 'Write a card', tag: RETROSPECTIVES, body: addRetroCardSchema },
  { method: 'delete', path: retrospectives('/{id}/cards/{itemId}'), summary: 'Delete one of your cards', tag: RETROSPECTIVES },
  { method: 'post', path: retrospectives('/{id}/vote'), summary: 'Put votes on a card or group', tag: RETROSPECTIVES, body: retroVoteSchema },
  { method: 'post', path: retrospectives('/{id}/actions'), summary: 'Add an action item', tag: RETROSPECTIVES, body: addRetroActionSchema },
  { method: 'post', path: retrospectives('/{id}/actions/{itemId}/done'), summary: 'Tick an action item off, or reopen it', tag: RETROSPECTIVES, body: markRetroActionSchema },
  { method: 'delete', path: retrospectives('/{id}/actions/{itemId}'), summary: 'Delete an action item', tag: RETROSPECTIVES },

  // Refinement
  { method: 'get', path: refinements(''), summary: 'List refinement meetings', tag: REFINEMENT, query: [['archived', 'Set to `true` to list archived meetings instead.']], returns: 'The meetings: id, name, createdAt and archivedAt.' },
  { method: 'post', path: refinements(''), summary: 'Start a refinement meeting', tag: REFINEMENT, body: createRefinementSchema, returns: 'The new meeting’s `id`.' },
  { method: 'get', path: refinements('/{id}'), summary: 'Get a meeting with its stories, notes, criteria and outcomes', tag: REFINEMENT, returns: 'The meeting as people see it. Other people’s answers are only included once revealed.' },
  { method: 'delete', path: refinements('/{id}'), summary: 'Delete a meeting', tag: REFINEMENT },
  { method: 'get', path: refinements('/{id}/summary'), summary: 'Get a meeting’s summary', tag: REFINEMENT, returns: 'The name and a row per story with its outcome.' },
  { method: 'get', path: refinements('/{id}/summary.csv'), summary: 'Download a meeting’s summary as CSV', tag: REFINEMENT, returns: 'The summary as CSV.', contentType: 'text/csv' },
  { method: 'post', path: refinements('/{id}/archive'), summary: 'Archive a meeting', tag: REFINEMENT },
  { method: 'post', path: refinements('/{id}/restore'), summary: 'Restore an archived meeting', tag: REFINEMENT },
  { method: 'post', path: refinements('/{id}/stories'), summary: 'Add a story', tag: REFINEMENT, body: addRefinementStorySchema },
  { method: 'delete', path: refinements('/{id}/stories/{itemId}'), summary: 'Delete a story', tag: REFINEMENT },
  { method: 'post', path: refinements('/{id}/stories/{itemId}/title'), summary: 'Change a story’s title', tag: REFINEMENT, body: renameStorySchema },
  { method: 'post', path: refinements('/{id}/stories/{itemId}/description'), summary: 'Change a story’s description', tag: REFINEMENT, body: describeStorySchema },
  { method: 'post', path: refinements('/{id}/stories/{itemId}/labels'), summary: 'Change a story’s labels', tag: REFINEMENT, body: storyLabelsSchema },
  { method: 'get', path: refinements('/{id}/stories/{itemId}/labels'), summary: 'List the labels a story can be given', tag: REFINEMENT, query: LABEL_QUERY, returns: LABELS_RETURNED },
  { method: 'post', path: refinements('/{id}/stories/{itemId}/notes'), summary: 'Save the notes on a story', tag: REFINEMENT, body: refinementNotesSchema },
  { method: 'get', path: refinements('/{id}/stories/{itemId}/tracker'), summary: 'Get where a story stands with its tracker', tag: REFINEMENT, returns: `${SYNC_RETURNED} With \`splits\`: the stories a Split listed, and their issues.` },
  { method: 'post', path: refinements('/{id}/stories/{itemId}/send'), summary: 'Send a story’s changes, acceptance criteria and notes to its issue', tag: REFINEMENT, returns: `${SENT_RETURNED} The acceptance criteria are written into the description as a checklist section, replaced when sent again; the notes are one comment on the issue, changed in place when sent again.` },
  { method: 'post', path: refinements('/{id}/stories/{itemId}/create-issue'), summary: 'Create a typed-in story as an issue in a tracker', tag: REFINEMENT, body: createInTrackerSchema, returns: `${CREATED_RETURNED} Its acceptance criteria go into the description, and its notes are posted as a comment.` },
  { method: 'post', path: refinements('/{id}/stories/{itemId}/split-issues'), summary: 'Create the stories a Split listed as issues in a tracker', tag: REFINEMENT, body: createInTrackerSchema, returns: 'Where the story stands with its tracker, with each of the Split’s stories and its issue (or why it could not be created) under `splits`. Each is only ever created once.' },
  { method: 'post', path: refinements('/{id}/stories/{itemId}/outcome'), summary: 'Set a story’s outcome: Ready, Needs work or Split', tag: REFINEMENT, body: refinementOutcomeSchema },
  { method: 'post', path: refinements('/{id}/current-story'), summary: 'Choose the story being discussed', tag: REFINEMENT, body: selectRefinementStorySchema },
];

/** The routes the API document describes, as [METHOD, path with :params]. Used to check they exist. */
export const documentedRoutes = routes.map(({ method, path }) => [
  method.toUpperCase(),
  path.replace(/\{(\w+)\}/g, ':$1'),
] as const);

const schemaOf = (schema: z.ZodType) => {
  const { $schema, ...rest } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
  void $schema;
  return rest;
};

const errors = {
  '401': { description: 'The token is missing, wrong, expired or revoked.' },
  '403': { description: 'The token’s owner may not do this, or the token can only read.' },
  '404': { description: 'Not found in the token’s organisation.' },
  '429': { description: `More than ${API_RATE_LIMIT} requests in a minute.` },
};

/** The OpenAPI document for the public API. */
export function buildOpenApi() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of routes) {
    const parameters = [
      ...[...route.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
        name,
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      })),
      ...(route.query ?? []).map(([name, description]) => ({
        name,
        in: 'query',
        description,
        schema: { type: 'string' },
      })),
    ];
    const ok = route.returns
      ? {
          '200': {
            description: route.returns,
            content: {
              [route.contentType ?? 'application/json']: {
                schema: route.contentType ? { type: 'string' } : { type: 'object' },
              },
            },
          },
        }
      : { '204': { description: 'Done.' } };
    (paths[route.path] ??= {})[route.method] = {
      summary: route.summary,
      tags: [route.tag],
      ...(parameters.length > 0 && { parameters }),
      ...(route.body && {
        requestBody: {
          required: true,
          content: { 'application/json': { schema: schemaOf(route.body) } },
        },
      }),
      responses: {
        ...ok,
        ...(route.body && { '400': { description: 'The request was not valid.' } }),
        ...errors,
      },
      // A read-only token may only call the ones that read.
      ...(route.method !== 'get' && { 'x-requires-scope': 'write' }),
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'OpenSCRUM API',
      version: '1.0.0',
      description:
        'The REST API behind OpenSCRUM. Make a personal API token under Account → API tokens and send it as `Authorization: Bearer os_…`. A token acts as its owner, in the organisation it was made in, with the same permissions. A read token can only make GET requests. Errors are JSON with an `error` or `message` field.',
    },
    servers: [{ url: 'https://app.open-scrum.com', description: 'The hosted service. Use your own address if you self-host.' }],
    security: [{ token: [] }],
    tags: [{ name: PLANNING }, { name: RETROSPECTIVES }, { name: REFINEMENT }],
    paths,
    components: {
      securitySchemes: {
        token: { type: 'http', scheme: 'bearer', description: 'A personal API token, starting `os_`.' },
      },
    },
  };
}

// Run directly, it writes the document the docs site publishes.
if (import.meta.main) {
  const file = fileURLToPath(new URL('../../../docs/public/openapi.json', import.meta.url));
  writeFileSync(file, `${JSON.stringify(buildOpenApi(), null, 2)}\n`);
  console.log(`Wrote ${file}`);
}
