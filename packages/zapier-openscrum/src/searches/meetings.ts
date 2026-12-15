import { apiUrl, requireUuid } from '../client.ts';
import type { Field, Search, ZObject } from '../types.ts';

interface ListMeetingsInput {
  archived?: boolean;
  team?: string;
  nameQuery?: string;
}

interface GetMeetingSummaryInput {
  meetingType: 'planning' | 'retrospective' | 'refinement';
  meetingId: string;
}

interface GetRetroActionItemsInput {
  retrospectiveId: string;
}

const LIST_FILTER_FIELDS: Field[] = [
  {
    key: 'archived',
    label: 'Archived Only',
    type: 'boolean',
    required: false,
    default: 'false',
    helpText: 'Set to true to list archived meetings instead of active ones.',
  },
  {
    key: 'team',
    label: 'Team Filter',
    type: 'string',
    required: false,
    placeholder: 'Optional team UUID or "mine"',
    helpText: 'Leave blank for all teams, enter "mine" for your teams, or provide a team UUID.',
  },
  {
    key: 'nameQuery',
    label: 'Name Contains',
    type: 'string',
    required: false,
    placeholder: 'Sprint 43',
    helpText: 'Optional case-insensitive substring filter applied to the returned meeting names.',
  },
];

function buildParams(input: ListMeetingsInput, z: ZObject): Record<string, string> {
  const params: Record<string, string> = {};
  if (input.archived) params.archived = 'true';
  const team = input.team?.trim();
  if (team) {
    if (team !== 'mine' && team !== 'all') {
      requireUuid(team, 'Team ID', z);
    }
    params.team = team;
  }
  return params;
}

function filterByName<T extends Record<string, unknown>>(items: T[], query?: string): T[] {
  const needle = query?.trim().toLowerCase();
  if (!needle) return items;
  return items.filter((item) => typeof item.name === 'string' && item.name.toLowerCase().includes(needle));
}

export const findPlanningSessions: Search<ListMeetingsInput> = {
  key: 'find_planning_sessions',
  noun: 'Planning Session',
  display: {
    label: 'Find Planning Sessions',
    description: 'Lists planning poker sessions (optionally filtered by archived status, team, or name).',
    important: true,
  },
  operation: {
    inputFields: LIST_FILTER_FIELDS,
    perform: async (z, bundle) => {
      const response = await z.request<Record<string, unknown>[]>({
        url: apiUrl(bundle, '/api/planning/sessions'),
        method: 'GET',
        params: buildParams(bundle.inputData, z),
      });
      const rows = Array.isArray(response.json) ? response.json : [];
      return filterByName(rows, bundle.inputData.nameQuery);
    },
    sample: {
      id: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
      name: 'Sprint 43 Planning',
      createdAt: '2026-12-15T09:00:00.000Z',
      archivedAt: null,
      teamId: null,
      asyncEndsAt: null,
      asyncRevealedAt: null,
    },
    outputFields: [
      { key: 'id', label: 'Session ID', type: 'string' },
      { key: 'name', label: 'Session Name', type: 'string' },
      { key: 'createdAt', label: 'Created At', type: 'datetime' },
      { key: 'archivedAt', label: 'Archived At', type: 'datetime' },
      { key: 'teamId', label: 'Team ID', type: 'string' },
    ],
  },
};

export const findRetrospectives: Search<ListMeetingsInput> = {
  key: 'find_retrospectives',
  noun: 'Retrospective',
  display: {
    label: 'Find Retrospectives',
    description: 'Lists retrospectives (optionally filtered by archived status, team, or name).',
    important: true,
  },
  operation: {
    inputFields: LIST_FILTER_FIELDS,
    perform: async (z, bundle) => {
      const response = await z.request<Record<string, unknown>[]>({
        url: apiUrl(bundle, '/api/retrospectives'),
        method: 'GET',
        params: buildParams(bundle.inputData, z),
      });
      const rows = Array.isArray(response.json) ? response.json : [];
      return filterByName(rows, bundle.inputData.nameQuery);
    },
    sample: {
      id: '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
      name: 'Sprint 42 Retrospective',
      phase: 'discuss',
      createdAt: '2026-12-10T15:00:00.000Z',
      archivedAt: null,
      isPrivate: false,
    },
    outputFields: [
      { key: 'id', label: 'Retrospective ID', type: 'string' },
      { key: 'name', label: 'Retrospective Name', type: 'string' },
      { key: 'phase', label: 'Phase', type: 'string' },
      { key: 'createdAt', label: 'Created At', type: 'datetime' },
      { key: 'archivedAt', label: 'Archived At', type: 'datetime' },
    ],
  },
};

export const findRefinements: Search<ListMeetingsInput> = {
  key: 'find_refinements',
  noun: 'Refinement Meeting',
  display: {
    label: 'Find Refinement Meetings',
    description: 'Lists refinement meetings (optionally filtered by archived status, team, or name).',
    important: true,
  },
  operation: {
    inputFields: LIST_FILTER_FIELDS,
    perform: async (z, bundle) => {
      const response = await z.request<Record<string, unknown>[]>({
        url: apiUrl(bundle, '/api/refinements'),
        method: 'GET',
        params: buildParams(bundle.inputData, z),
      });
      const rows = Array.isArray(response.json) ? response.json : [];
      return filterByName(rows, bundle.inputData.nameQuery);
    },
    sample: {
      id: '3a4b5c6d-7e8f-4a1b-9c2d-3e4f5a6b7c8d',
      name: 'Backlog Refinement',
      createdAt: '2026-12-12T11:00:00.000Z',
      archivedAt: null,
      teamId: null,
    },
    outputFields: [
      { key: 'id', label: 'Refinement ID', type: 'string' },
      { key: 'name', label: 'Meeting Name', type: 'string' },
      { key: 'createdAt', label: 'Created At', type: 'datetime' },
      { key: 'archivedAt', label: 'Archived At', type: 'datetime' },
      { key: 'teamId', label: 'Team ID', type: 'string' },
    ],
  },
};

export const getMeetingSummary: Search<GetMeetingSummaryInput> = {
  key: 'get_meeting_summary',
  noun: 'Meeting Summary',
  display: {
    label: 'Get Meeting Summary',
    description: 'Reads the summary of a planning poker session, retrospective, or refinement meeting.',
    important: true,
  },
  operation: {
    inputFields: [
      {
        key: 'meetingType',
        label: 'Meeting Type',
        type: 'string',
        required: true,
        default: 'planning',
        choices: {
          planning: 'Planning poker session',
          retrospective: 'Retrospective',
          refinement: 'Refinement meeting',
        },
      },
      {
        key: 'meetingId',
        label: 'Meeting ID',
        type: 'string',
        required: true,
        placeholder: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
        helpText: 'UUID of the meeting.',
      },
    ],
    perform: async (z, bundle) => {
      const meetingId = requireUuid(bundle.inputData.meetingId, 'Meeting ID', z);
      const meetingType = bundle.inputData.meetingType;
      const pathMap: Record<GetMeetingSummaryInput['meetingType'], string> = {
        planning: `/api/planning/sessions/${meetingId}/summary`,
        retrospective: `/api/retrospectives/${meetingId}/summary`,
        refinement: `/api/refinements/${meetingId}/summary`,
      };
      const path = pathMap[meetingType];
      if (!path) {
        throw new z.errors.Error(
          'Meeting Type must be "planning", "retrospective", or "refinement".',
          'InvalidInput',
          400,
        );
      }

      const response = await z.request<Record<string, unknown>>({
        url: apiUrl(bundle, path),
        method: 'GET',
      });
      return [{ id: meetingId, meetingType, ...response.json }];
    },
    sample: {
      id: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
      meetingType: 'planning',
      name: 'Sprint 43 Planning',
      total: 13,
      rows: [],
      text: 'Sprint 43 Planning\nTotal: 13 points',
    },
    outputFields: [
      { key: 'id', label: 'Meeting ID', type: 'string' },
      { key: 'meetingType', label: 'Meeting Type', type: 'string' },
      { key: 'name', label: 'Meeting Name', type: 'string' },
      { key: 'text', label: 'Plain Text Summary', type: 'text' },
    ],
  },
};

export const getRetrospectiveActionItems: Search<GetRetroActionItemsInput> = {
  key: 'get_retrospective_action_items',
  noun: 'Retrospective Action Items',
  display: {
    label: 'Get Retrospective Action Items',
    description:
      'Reads a retrospective’s action items and unfinished items from the previous retrospective (never returns private cards).',
    important: false,
  },
  operation: {
    inputFields: [
      {
        key: 'retrospectiveId',
        label: 'Retrospective ID',
        type: 'string',
        required: true,
        placeholder: '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
      },
    ],
    perform: async (z, bundle) => {
      const retrospectiveId = requireUuid(bundle.inputData.retrospectiveId, 'Retrospective ID', z);
      const response = await z.request<{
        id: string;
        name: string;
        phase: string;
        actions: unknown[];
        previous: { name: string; actions: unknown[] } | null;
      }>({
        url: apiUrl(bundle, `/api/retrospectives/${retrospectiveId}`),
        method: 'GET',
      });
      const retro = response.json;
      return [
        {
          id: retro.id ?? retrospectiveId,
          name: retro.name,
          phase: retro.phase,
          actions: retro.actions,
          previous: retro.previous,
        },
      ];
    },
    sample: {
      id: '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
      name: 'Sprint 42 Retrospective',
      phase: 'discuss',
      actions: [{ id: 'a1', title: 'Automate release notes in CI', owner: null, done: false }],
      previous: null,
    },
    outputFields: [
      { key: 'id', label: 'Retrospective ID', type: 'string' },
      { key: 'name', label: 'Retrospective Name', type: 'string' },
      { key: 'phase', label: 'Phase', type: 'string' },
    ],
  },
};
