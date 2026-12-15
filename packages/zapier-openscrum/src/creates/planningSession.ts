import {
  addPlanningStories,
  apiUrl,
  normalizeBaseUrl,
  parseCardsInput,
  parseStoriesInput,
  requireUuid,
} from '../client.ts';
import type { Create } from '../types.ts';

interface CreatePlanningSessionInput {
  name: string;
  teamId?: string;
  cards?: string | string[];
  stories?: string | Array<string | { title: string; description?: string }>;
}

interface AddPlanningStoriesInput {
  sessionId: string;
  stories: string | Array<string | { title: string; description?: string }>;
}

export const createPlanningSession: Create<CreatePlanningSessionInput> = {
  key: 'create_planning_session',
  noun: 'Planning Session',
  display: {
    label: 'Create Planning Session',
    description:
      'Starts a new planning poker session (requires a Read and write personal API token), with optional team, custom cards, and initial stories.',
    important: true,
  },
  operation: {
    inputFields: [
      {
        key: 'name',
        label: 'Session Name',
        type: 'string',
        required: true,
        placeholder: 'Sprint 43 Planning',
        helpText: 'Name of the planning poker session (1–100 characters).',
      },
      {
        key: 'teamId',
        label: 'Team ID',
        type: 'string',
        required: false,
        placeholder: 'Optional team UUID',
        helpText: 'Optional team UUID. Leave empty to start an organisation-wide session.',
      },
      {
        key: 'cards',
        label: 'Cards',
        type: 'string',
        required: false,
        placeholder: '0, 1, 2, 3, 5, 8, 13, 21',
        helpText:
          'Optional comma-separated card values (or JSON array). Leave empty to use the team or organisation default deck.',
      },
      {
        key: 'stories',
        label: 'Initial Stories',
        type: 'text',
        required: false,
        placeholder: 'As a user I can reset my password\nAdd CSV export to summaries',
        helpText:
          'Optional initial stories to add right after creation: one story title per line, or a JSON array of `{ "title", "description" }` objects (up to 100).',
      },
    ],
    perform: async (z, bundle) => {
      const name = (bundle.inputData.name ?? '').trim();
      if (!name) {
        throw new z.errors.Error('Session Name is required.', 'InvalidInput', 400);
      }
      const teamIdRaw = bundle.inputData.teamId?.trim();
      const teamId = teamIdRaw ? requireUuid(teamIdRaw, 'Team ID', z) : undefined;
      const cards = parseCardsInput(bundle.inputData.cards, z);
      const stories = parseStoriesInput(bundle.inputData.stories, z);

      const response = await z.request<{ id: string }>({
        url: apiUrl(bundle, '/api/planning/sessions'),
        method: 'POST',
        body: {
          name,
          ...(teamId ? { teamId } : {}),
          ...(cards ? { cards } : {}),
        },
      });

      const sessionId = response.json.id;
      let storiesAdded = 0;
      if (stories.length > 0) {
        const added = await addPlanningStories(z, bundle, sessionId, stories);
        storiesAdded = added.storiesAdded;
      }

      const base = normalizeBaseUrl(bundle.authData?.baseUrl);
      return {
        id: sessionId,
        name,
        teamId: teamId ?? null,
        storiesAdded,
        url: `${base}/planning/${sessionId}`,
      };
    },
    sample: {
      id: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
      name: 'Sprint 43 Planning',
      teamId: null,
      storiesAdded: 2,
      url: 'https://app.open-scrum.com/planning/0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
    },
    outputFields: [
      { key: 'id', label: 'Session ID', type: 'string' },
      { key: 'name', label: 'Session Name', type: 'string' },
      { key: 'teamId', label: 'Team ID', type: 'string' },
      { key: 'storiesAdded', label: 'Stories Added', type: 'integer' },
      { key: 'url', label: 'Session URL', type: 'string' },
    ],
  },
};

export const addPlanningStoriesCreate: Create<AddPlanningStoriesInput> = {
  key: 'add_planning_stories',
  noun: 'Stories',
  display: {
    label: 'Add Stories to Planning Session',
    description: 'Adds one or more stories to an existing planning poker session (requires a Read and write token).',
    important: true,
  },
  operation: {
    inputFields: [
      {
        key: 'sessionId',
        label: 'Planning Session ID',
        type: 'string',
        required: true,
        placeholder: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
        helpText: 'UUID of the planning poker session.',
      },
      {
        key: 'stories',
        label: 'Stories',
        type: 'text',
        required: true,
        placeholder: 'As a user I can reset my password\nAdd CSV export to summaries',
        helpText:
          'One story title per line, or a JSON array of `{ "title", "description" }` objects (up to 100 stories).',
      },
    ],
    perform: async (z, bundle) => {
      const stories = parseStoriesInput(bundle.inputData.stories, z);
      const result = await addPlanningStories(z, bundle, bundle.inputData.sessionId, stories);
      return {
        id: result.sessionId,
        sessionId: result.sessionId,
        storiesAdded: result.storiesAdded,
      };
    },
    sample: {
      id: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
      sessionId: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
      storiesAdded: 2,
    },
    outputFields: [
      { key: 'sessionId', label: 'Planning Session ID', type: 'string' },
      { key: 'storiesAdded', label: 'Stories Added', type: 'integer' },
    ],
  },
};
