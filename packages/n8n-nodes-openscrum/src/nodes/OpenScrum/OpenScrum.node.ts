import {
  OpenScrumClient,
  OpenScrumError,
  parseCardsInput,
  parseStoriesInput,
  requireUuid,
  validateIsoDate,
  type OpenScrumCredentials,
} from '../../client.ts';
import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeType,
  INodeTypeDescription,
} from '../../types.ts';

function buildListQuery(archived: boolean, team: string): string {
  const params = new URLSearchParams();
  if (archived) params.set('archived', 'true');
  const trimmedTeam = team.trim();
  if (trimmedTeam) {
    if (trimmedTeam !== 'mine' && trimmedTeam !== 'all') {
      requireUuid(trimmedTeam, 'Team ID');
    }
    params.set('team', trimmedTeam);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export class OpenScrum implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'OpenSCRUM',
    name: 'openScrum',
    icon: 'file:openscrum.svg',
    group: ['transform'],
    version: 1,
    subtitle: '={{$parameter["resource"] + ": " + $parameter["operation"]}}',
    description:
      'Create planning sessions, add stories, record retrospective action items, list meetings, and read summaries via the OpenSCRUM REST API.',
    defaults: {
      name: 'OpenSCRUM',
    },
    inputs: ['main'],
    outputs: ['main'],
    credentials: [
      {
        name: 'openScrumApi',
        required: true,
      },
    ],
    properties: [
      {
        displayName: 'Resource',
        name: 'resource',
        type: 'options',
        noDataExpression: true,
        default: 'planningSession',
        options: [
          {
            name: 'Planning Session',
            value: 'planningSession',
          },
          {
            name: 'Retrospective',
            value: 'retrospective',
          },
          {
            name: 'Refinement Meeting',
            value: 'refinement',
          },
          {
            name: 'Team',
            value: 'team',
          },
        ],
      },

      // ── Planning Session operations ──────────────────────────────────────
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: { show: { resource: ['planningSession'] } },
        default: 'create',
        options: [
          {
            name: 'Create',
            value: 'create',
            description: 'Create a new planning poker session, optionally with a team, deck, and initial stories',
            action: 'Create a planning session',
          },
          {
            name: 'Add Stories',
            value: 'addStories',
            description: 'Add one or more stories to an existing planning session',
            action: 'Add stories to a planning session',
          },
          {
            name: 'List',
            value: 'list',
            description: 'List planning poker sessions',
            action: 'List planning sessions',
          },
          {
            name: 'Get Summary',
            value: 'getSummary',
            description: 'Get a planning session summary with estimates, vote spread, and unestimated stories',
            action: 'Get a planning session summary',
          },
        ],
      },

      // ── Retrospective operations ─────────────────────────────────────────
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: { show: { resource: ['retrospective'] } },
        default: 'addActionItem',
        options: [
          {
            name: 'Add Action Item',
            value: 'addActionItem',
            description: 'Add an action item to a retrospective in the Discuss phase',
            action: 'Add an action item to a retrospective',
          },
          {
            name: 'List',
            value: 'list',
            description: 'List retrospectives',
            action: 'List retrospectives',
          },
          {
            name: 'Get Action Items',
            value: 'getActionItems',
            description: 'Get a retrospective’s action items (without private retrospective cards)',
            action: 'Get retrospective action items',
          },
          {
            name: 'Get Summary',
            value: 'getSummary',
            description: 'Get a retrospective’s plain-text summary',
            action: 'Get a retrospective summary',
          },
        ],
      },

      // ── Refinement operations ────────────────────────────────────────────
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: { show: { resource: ['refinement'] } },
        default: 'list',
        options: [
          {
            name: 'List',
            value: 'list',
            description: 'List refinement meetings',
            action: 'List refinement meetings',
          },
          {
            name: 'Get Summary',
            value: 'getSummary',
            description: 'Get a refinement meeting summary with story outcomes, notes, and acceptance criteria',
            action: 'Get a refinement meeting summary',
          },
        ],
      },

      // ── Team operations ──────────────────────────────────────────────────
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        displayOptions: { show: { resource: ['team'] } },
        default: 'list',
        options: [
          {
            name: 'List',
            value: 'list',
            description: 'List teams in the token’s organisation',
            action: 'List teams',
          },
        ],
      },

      // ── Planning Session: Create fields ──────────────────────────────────
      {
        displayName: 'Session Name',
        name: 'name',
        type: 'string',
        default: '',
        required: true,
        placeholder: 'Sprint 43 Planning',
        description: 'Name of the planning poker session (1–100 characters).',
        displayOptions: { show: { resource: ['planningSession'], operation: ['create'] } },
      },
      {
        displayName: 'Team ID',
        name: 'teamId',
        type: 'string',
        default: '',
        placeholder: 'Optional team UUID',
        description: 'Optional team UUID. Leave empty to create an organisation-wide session.',
        displayOptions: { show: { resource: ['planningSession'], operation: ['create'] } },
      },
      {
        displayName: 'Cards',
        name: 'cards',
        type: 'string',
        default: '',
        placeholder: '0, 1, 2, 3, 5, 8, 13, 21',
        description:
          'Optional comma-separated card values or JSON array. Leave empty to use the team or organisation default deck.',
        displayOptions: { show: { resource: ['planningSession'], operation: ['create'] } },
      },
      {
        displayName: 'Initial Stories',
        name: 'stories',
        type: 'string',
        typeOptions: { rows: 5 },
        default: '',
        placeholder: 'As a user I can reset my password\nAdd CSV export to summaries',
        description:
          'Optional initial stories to add right after creation: one title per line, or a JSON array of strings or { "title", "description" } objects (up to 100).',
        displayOptions: { show: { resource: ['planningSession'], operation: ['create'] } },
      },

      // ── Planning Session: Add Stories & Get Summary fields ───────────────
      {
        displayName: 'Planning Session ID',
        name: 'sessionId',
        type: 'string',
        default: '',
        required: true,
        placeholder: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
        description: 'UUID of the planning poker session.',
        displayOptions: {
          show: { resource: ['planningSession'], operation: ['addStories', 'getSummary'] },
        },
      },
      {
        displayName: 'Stories',
        name: 'stories',
        type: 'string',
        typeOptions: { rows: 6 },
        default: '',
        required: true,
        placeholder: 'As a user I can reset my password\nAdd CSV export to summaries',
        description:
          'One story title per line, or a JSON array of strings or { "title", "description" } objects (up to 100 stories).',
        displayOptions: { show: { resource: ['planningSession'], operation: ['addStories'] } },
      },

      // ── Retrospective fields ─────────────────────────────────────────────
      {
        displayName: 'Retrospective ID',
        name: 'retrospectiveId',
        type: 'string',
        default: '',
        required: true,
        placeholder: '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
        description: 'UUID of the retrospective.',
        displayOptions: {
          show: {
            resource: ['retrospective'],
            operation: ['addActionItem', 'getActionItems', 'getSummary'],
          },
        },
      },
      {
        displayName: 'Action Item Title',
        name: 'title',
        type: 'string',
        default: '',
        required: true,
        placeholder: 'Automate release notes in CI',
        description: 'What is to be done (1–200 characters). OpenSCRUM requires the retrospective to be in the Discuss phase.',
        displayOptions: { show: { resource: ['retrospective'], operation: ['addActionItem'] } },
      },
      {
        displayName: 'Owner User ID',
        name: 'ownerId',
        type: 'string',
        default: '',
        placeholder: 'Optional user UUID',
        description: 'Optional UUID of the organisation/team member who owns the action item.',
        displayOptions: { show: { resource: ['retrospective'], operation: ['addActionItem'] } },
      },
      {
        displayName: 'Due Date',
        name: 'dueOn',
        type: 'string',
        default: '',
        placeholder: '2026-12-31',
        description: 'Optional due date in YYYY-MM-DD format.',
        displayOptions: { show: { resource: ['retrospective'], operation: ['addActionItem'] } },
      },

      // ── Refinement fields ────────────────────────────────────────────────
      {
        displayName: 'Refinement Meeting ID',
        name: 'refinementId',
        type: 'string',
        default: '',
        required: true,
        placeholder: '3f1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
        description: 'UUID of the refinement meeting.',
        displayOptions: { show: { resource: ['refinement'], operation: ['getSummary'] } },
      },

      // ── Shared List filters ──────────────────────────────────────────────
      {
        displayName: 'Archived Only',
        name: 'archived',
        type: 'boolean',
        default: false,
        description: 'Whether to list archived meetings instead of active ones.',
        displayOptions: {
          show: {
            resource: ['planningSession', 'retrospective', 'refinement'],
            operation: ['list'],
          },
        },
      },
      {
        displayName: 'Team Filter',
        name: 'team',
        type: 'string',
        default: '',
        placeholder: 'Leave empty for all, "mine", or a team UUID',
        description: 'Optional filter: leave blank for all teams, enter "mine" for your teams, or provide a team UUID.',
        displayOptions: {
          show: {
            resource: ['planningSession', 'retrospective', 'refinement'],
            operation: ['list'],
          },
        },
      },
    ],
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const credentials = (await this.getCredentials('openScrumApi')) as OpenScrumCredentials;
    const client = new OpenScrumClient(credentials);
    const returnData: INodeExecutionData[] = [];

    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      try {
        const resource = String(this.getNodeParameter('resource', itemIndex));
        const operation = String(this.getNodeParameter('operation', itemIndex));
        const output = await runOperation(this, client, resource, operation, itemIndex);

        if (Array.isArray(output)) {
          for (const entry of output) {
            returnData.push({
              json: (entry && typeof entry === 'object' ? entry : { value: entry }) as IDataObject,
              pairedItem: { item: itemIndex },
            });
          }
        } else {
          returnData.push({
            json: (output && typeof output === 'object' ? output : { value: output }) as IDataObject,
            pairedItem: { item: itemIndex },
          });
        }
      } catch (error) {
        const message =
          error instanceof OpenScrumError
            ? error.message
            : error instanceof Error
              ? error.message
              : 'Unexpected error calling OpenSCRUM.';

        if (this.continueOnFail()) {
          returnData.push({
            json: {
              error: message,
              ...(error instanceof OpenScrumError && error.statusCode !== undefined
                ? { statusCode: error.statusCode }
                : {}),
            },
            pairedItem: { item: itemIndex },
          });
          continue;
        }
        throw error instanceof OpenScrumError ? error : new OpenScrumError(message);
      }
    }

    return [returnData];
  }
}

async function runOperation(
  ctx: IExecuteFunctions,
  client: OpenScrumClient,
  resource: string,
  operation: string,
  itemIndex: number,
): Promise<unknown> {
  if (resource === 'planningSession') {
    if (operation === 'create') {
      const name = String(ctx.getNodeParameter('name', itemIndex) ?? '').trim();
      if (!name) throw new OpenScrumError('Session Name is required.');

      const teamIdRaw = String(ctx.getNodeParameter('teamId', itemIndex, '') ?? '').trim();
      const teamId = teamIdRaw ? requireUuid(teamIdRaw, 'Team ID') : undefined;
      const cards = parseCardsInput(ctx.getNodeParameter('cards', itemIndex, ''));
      const stories = parseStoriesInput(ctx.getNodeParameter('stories', itemIndex, ''));

      const created = await client.post<{ id: string }>('/api/planning/sessions', {
        name,
        ...(teamId ? { teamId } : {}),
        ...(cards ? { cards } : {}),
      });

      let storiesAdded = 0;
      if (stories.length > 0) {
        const added = await client.addStories(created.id, stories);
        storiesAdded = added.storiesAdded;
      }

      return {
        id: created.id,
        name,
        teamId: teamId ?? null,
        storiesAdded,
        url: `${client.baseUrl}/planning/${created.id}`,
      };
    }

    if (operation === 'addStories') {
      const sessionId = String(ctx.getNodeParameter('sessionId', itemIndex) ?? '');
      const stories = parseStoriesInput(ctx.getNodeParameter('stories', itemIndex, ''));
      return client.addStories(sessionId, stories);
    }

    if (operation === 'list') {
      const archived = Boolean(ctx.getNodeParameter('archived', itemIndex, false));
      const team = String(ctx.getNodeParameter('team', itemIndex, '') ?? '');
      return client.get(`/api/planning/sessions${buildListQuery(archived, team)}`);
    }

    if (operation === 'getSummary') {
      const sessionId = requireUuid(
        String(ctx.getNodeParameter('sessionId', itemIndex) ?? ''),
        'Planning session ID',
      );
      return client.get(`/api/planning/sessions/${sessionId}/summary`);
    }
  }

  if (resource === 'retrospective') {
    if (operation === 'list') {
      const archived = Boolean(ctx.getNodeParameter('archived', itemIndex, false));
      const team = String(ctx.getNodeParameter('team', itemIndex, '') ?? '');
      return client.get(`/api/retrospectives${buildListQuery(archived, team)}`);
    }

    if (operation === 'addActionItem') {
      const retrospectiveId = requireUuid(
        String(ctx.getNodeParameter('retrospectiveId', itemIndex) ?? ''),
        'Retrospective ID',
      );
      const title = String(ctx.getNodeParameter('title', itemIndex) ?? '').trim();
      if (!title) throw new OpenScrumError('Action Item Title is required.');

      const ownerRaw = String(ctx.getNodeParameter('ownerId', itemIndex, '') ?? '').trim();
      const ownerId = ownerRaw ? requireUuid(ownerRaw, 'Owner User ID') : undefined;
      const dueRaw = String(ctx.getNodeParameter('dueOn', itemIndex, '') ?? '').trim();
      const dueOn = dueRaw ? validateIsoDate(dueRaw, 'Due Date') : undefined;

      await client.post(`/api/retrospectives/${retrospectiveId}/actions`, {
        title,
        ...(ownerId ? { ownerId } : {}),
        ...(dueOn ? { dueOn } : {}),
      });

      return {
        added: true,
        retrospectiveId,
        title,
        ownerId: ownerId ?? null,
        dueOn: dueOn ?? null,
      };
    }

    if (operation === 'getActionItems') {
      const retrospectiveId = requireUuid(
        String(ctx.getNodeParameter('retrospectiveId', itemIndex) ?? ''),
        'Retrospective ID',
      );
      const retro = await client.get<{
        id: string;
        name: string;
        phase: string;
        actions: unknown[];
        previous: { name: string; actions: unknown[] } | null;
      }>(`/api/retrospectives/${retrospectiveId}`);
      // Return only action items and metadata — never retrospective cards.
      return {
        id: retro.id ?? retrospectiveId,
        name: retro.name,
        phase: retro.phase,
        actions: retro.actions,
        previous: retro.previous,
      };
    }

    if (operation === 'getSummary') {
      const retrospectiveId = requireUuid(
        String(ctx.getNodeParameter('retrospectiveId', itemIndex) ?? ''),
        'Retrospective ID',
      );
      return client.get(`/api/retrospectives/${retrospectiveId}/summary`);
    }
  }

  if (resource === 'refinement') {
    if (operation === 'list') {
      const archived = Boolean(ctx.getNodeParameter('archived', itemIndex, false));
      const team = String(ctx.getNodeParameter('team', itemIndex, '') ?? '');
      return client.get(`/api/refinements${buildListQuery(archived, team)}`);
    }

    if (operation === 'getSummary') {
      const refinementId = requireUuid(
        String(ctx.getNodeParameter('refinementId', itemIndex) ?? ''),
        'Refinement meeting ID',
      );
      return client.get(`/api/refinements/${refinementId}/summary`);
    }
  }

  if (resource === 'team' && operation === 'list') {
    const info = await client.get<{ teams: unknown[]; defaultTeamId: string | null }>('/api/teams');
    return info.teams;
  }

  throw new OpenScrumError(`Unsupported operation "${operation}" for resource "${resource}".`);
}
