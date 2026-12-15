import {
  getHeaderValue,
  verifyOpenScrumSignature,
  type OpenScrumWebhookEvent,
} from '../client.ts';
import type { Bundle, Field, OutputField, Trigger, ZObject } from '../types.ts';

interface WebhookTriggerInput {
  signingSecret?: string;
  meetingType?: string;
}

const SIGNING_SECRET_FIELD: Field = {
  key: 'signingSecret',
  label: 'Webhook Signing Secret (Optional)',
  type: 'password',
  required: false,
  placeholder: 'whsec_...',
  helpText:
    'Optional signing secret copied when adding the webhook under **Settings → Webhooks** in OpenSCRUM. When provided, Zapier verifies the `OpenSCRUM-Signature` HMAC-SHA-256 header on every delivery.',
};

const MEETING_TYPE_FILTER_FIELD: Field = {
  key: 'meetingType',
  label: 'Meeting Type Filter (Optional)',
  type: 'string',
  required: false,
  choices: {
    planning: 'Planning poker',
    retrospective: 'Retrospective',
    refinement: 'Refinement',
    health_check: 'Health check',
    sprint_review: 'Sprint review',
  },
  helpText: 'Leave blank to trigger on all meeting types, or choose one meeting type to filter.',
};

const COMMON_OUTPUT_FIELDS: OutputField[] = [
  { key: 'id', label: 'Delivery ID', type: 'string' },
  { key: 'event', label: 'Event Name', type: 'string' },
  { key: 'createdAt', label: 'Created At', type: 'datetime' },
  { key: 'organizationId', label: 'Organisation ID', type: 'string' },
  { key: 'meetingId', label: 'Meeting ID', type: 'string' },
  { key: 'meetingType', label: 'Meeting Type', type: 'string' },
  { key: 'meetingName', label: 'Meeting Name', type: 'string' },
  { key: 'meetingUrl', label: 'Meeting URL', type: 'string' },
  { key: 'teamId', label: 'Team ID', type: 'string' },
];

const WEBHOOK_DIRECTIONS =
  'OpenSCRUM personal API tokens cannot modify organisation settings. Copy the webhook URL above, open **Settings → Webhooks** in OpenSCRUM (as an owner or admin), add a webhook pointing to this URL with the matching event selected, and optionally paste its `whsec_…` signing secret below.';

function normalizeWebhookRecord(
  expectedEvent: OpenScrumWebhookEvent,
  z: ZObject,
  bundle: Bundle<WebhookTriggerInput>,
): Record<string, unknown>[] {
  const payload = (bundle.cleanedRequest ?? {}) as Record<string, unknown>;
  const headers = bundle.rawRequest?.headers;

  const signingSecret = bundle.inputData?.signingSecret?.trim();
  if (signingSecret) {
    const signatureHeader = getHeaderValue(headers, 'openscrum-signature', 'x-openscrum-signature');
    const rawBody =
      typeof bundle.rawRequest?.content === 'string'
        ? bundle.rawRequest.content
        : typeof bundle.rawRequest?.body === 'string'
          ? bundle.rawRequest.body
          : JSON.stringify(payload);
    const verification = verifyOpenScrumSignature(signingSecret, signatureHeader, rawBody);
    if (!verification.valid) {
      throw new z.errors.Error(
        verification.reason ?? 'Invalid OpenSCRUM webhook signature.',
        'InvalidSignature',
        401,
      );
    }
  }

  const eventName =
    (typeof payload.event === 'string' && payload.event) ||
    getHeaderValue(headers, 'openscrum-event') ||
    '';

  if (!eventName || eventName === 'webhook.test' || eventName !== expectedEvent) {
    return [];
  }

  const data = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;
  const meeting = (data.meeting && typeof data.meeting === 'object' ? data.meeting : {}) as Record<string, unknown>;
  const story = (data.story && typeof data.story === 'object' ? data.story : undefined) as
    | Record<string, unknown>
    | undefined;
  const actionItem = (data.actionItem && typeof data.actionItem === 'object' ? data.actionItem : undefined) as
    | Record<string, unknown>
    | undefined;
  const owner = (actionItem?.owner && typeof actionItem.owner === 'object' ? actionItem.owner : undefined) as
    | Record<string, unknown>
    | undefined;

  const meetingTypeFilter = bundle.inputData?.meetingType?.trim();
  if (meetingTypeFilter && meeting.type !== meetingTypeFilter) {
    return [];
  }

  const deliveryId =
    (typeof payload.id === 'string' && payload.id) ||
    getHeaderValue(headers, 'openscrum-delivery') ||
    `${expectedEvent}-${String(payload.createdAt ?? Date.now())}`;

  return [
    {
      id: deliveryId,
      event: eventName,
      createdAt: typeof payload.createdAt === 'string' ? payload.createdAt : new Date().toISOString(),
      organizationId: typeof payload.organizationId === 'string' ? payload.organizationId : null,
      meetingId: meeting.id ?? null,
      meetingType: meeting.type ?? null,
      meetingName: meeting.name ?? null,
      meetingUrl: meeting.url ?? null,
      teamId: meeting.teamId ?? null,
      ...(story
        ? {
            storyId: story.id ?? null,
            storyTitle: story.title ?? null,
            storyKey: story.key ?? null,
            storyUrl: story.url ?? null,
          }
        : {}),
      ...(data.estimate !== undefined ? { estimate: data.estimate } : {}),
      ...(actionItem
        ? {
            actionItemId: actionItem.id ?? null,
            actionItemTitle: actionItem.title ?? null,
            ownerId: owner?.id ?? null,
            ownerName: owner?.name ?? null,
            ...(actionItem.area !== undefined ? { area: actionItem.area } : {}),
          }
        : {}),
      ...(data.outcome !== undefined ? { outcome: data.outcome } : {}),
      ...(data.splitTitles !== undefined ? { splitTitles: data.splitTitles } : {}),
      data,
    },
  ];
}

function makeWebhookTrigger(config: {
  key: string;
  event: OpenScrumWebhookEvent;
  noun: string;
  label: string;
  description: string;
  important?: boolean;
  allowMeetingTypeFilter?: boolean;
  sample: Record<string, unknown>;
  extraOutputFields?: OutputField[];
}): Trigger<WebhookTriggerInput> {
  return {
    key: config.key,
    noun: config.noun,
    display: {
      label: config.label,
      description: config.description,
      important: config.important ?? true,
      directions: WEBHOOK_DIRECTIONS,
    },
    operation: {
      type: 'hook',
      inputFields: [
        ...(config.allowMeetingTypeFilter ? [MEETING_TYPE_FILTER_FIELD] : []),
        SIGNING_SECRET_FIELD,
      ],
      perform: (z, bundle) => normalizeWebhookRecord(config.event, z, bundle),
      performList: () => [config.sample],
      sample: config.sample,
      outputFields: [...COMMON_OUTPUT_FIELDS, ...(config.extraOutputFields ?? [])],
    },
  };
}

export const meetingCreatedTrigger = makeWebhookTrigger({
  key: 'meeting_created',
  event: 'meeting.created',
  noun: 'Meeting',
  label: 'Meeting Started',
  description: 'Triggers when a planning poker session, retrospective, refinement meeting, health check, or sprint review is started.',
  allowMeetingTypeFilter: true,
  sample: {
    id: '5f0c3c3e-8a6f-4d6e-9d2b-0c1d6b0f6a01',
    event: 'meeting.created',
    createdAt: '2026-12-15T09:00:00.000Z',
    organizationId: '7a1f2b34-5c6d-4e7f-8091-a2b3c4d5e6f7',
    meetingId: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
    meetingType: 'planning',
    meetingName: 'Sprint 43 Planning',
    meetingUrl: 'https://app.open-scrum.com/planning/0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
    teamId: null,
    data: {
      meeting: {
        id: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
        type: 'planning',
        name: 'Sprint 43 Planning',
        teamId: null,
        url: 'https://app.open-scrum.com/planning/0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
      },
    },
  },
});

export const meetingArchivedTrigger = makeWebhookTrigger({
  key: 'meeting_archived',
  event: 'meeting.archived',
  noun: 'Meeting',
  label: 'Meeting Archived',
  description: 'Triggers when a meeting is archived in OpenSCRUM.',
  allowMeetingTypeFilter: true,
  sample: {
    id: '5f0c3c3e-8a6f-4d6e-9d2b-0c1d6b0f6a02',
    event: 'meeting.archived',
    createdAt: '2026-12-15T10:30:00.000Z',
    organizationId: '7a1f2b34-5c6d-4e7f-8091-a2b3c4d5e6f7',
    meetingId: '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
    meetingType: 'retrospective',
    meetingName: 'Sprint 42 Retrospective',
    meetingUrl: 'https://app.open-scrum.com/retrospectives/5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
    teamId: null,
    data: {
      meeting: {
        id: '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
        type: 'retrospective',
        name: 'Sprint 42 Retrospective',
        teamId: null,
        url: 'https://app.open-scrum.com/retrospectives/5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
      },
    },
  },
});

export const meetingRevealedTrigger = makeWebhookTrigger({
  key: 'meeting_revealed',
  event: 'meeting.revealed',
  noun: 'Meeting',
  label: 'Async Meeting Revealed',
  description: 'Triggers when an async meeting is revealed at its end time or earlier.',
  allowMeetingTypeFilter: true,
  sample: {
    id: '5f0c3c3e-8a6f-4d6e-9d2b-0c1d6b0f6a03',
    event: 'meeting.revealed',
    createdAt: '2026-12-15T12:00:00.000Z',
    organizationId: '7a1f2b34-5c6d-4e7f-8091-a2b3c4d5e6f7',
    meetingId: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
    meetingType: 'planning',
    meetingName: 'Async Sprint 43 Planning',
    meetingUrl: 'https://app.open-scrum.com/planning/0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
    teamId: null,
    data: {
      meeting: {
        id: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
        type: 'planning',
        name: 'Async Sprint 43 Planning',
        teamId: null,
        url: 'https://app.open-scrum.com/planning/0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
      },
    },
  },
});

export const estimateAgreedTrigger = makeWebhookTrigger({
  key: 'estimate_agreed',
  event: 'estimate.agreed',
  noun: 'Estimate',
  label: 'Estimate Agreed',
  description: 'Triggers when a team saves an agreed estimate for a story in planning poker (never includes individual votes).',
  sample: {
    id: '5f0c3c3e-8a6f-4d6e-9d2b-0c1d6b0f6a04',
    event: 'estimate.agreed',
    createdAt: '2026-12-15T09:41:07.512Z',
    organizationId: '7a1f2b34-5c6d-4e7f-8091-a2b3c4d5e6f7',
    meetingId: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
    meetingType: 'planning',
    meetingName: 'Sprint 43 Planning',
    meetingUrl: 'https://app.open-scrum.com/planning/0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
    teamId: null,
    storyId: '8b2e3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
    storyTitle: 'As a user I can reset my password',
    storyKey: 'OPE-12',
    storyUrl: 'https://linear.app/example/issue/OPE-12',
    estimate: '5',
    data: {
      meeting: {
        id: '0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
        type: 'planning',
        name: 'Sprint 43 Planning',
        teamId: null,
        url: 'https://app.open-scrum.com/planning/0b6c1b5e-3a59-4f4b-9c36-1a7f9a0f2d10',
      },
      story: {
        id: '8b2e3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
        title: 'As a user I can reset my password',
        key: 'OPE-12',
        url: 'https://linear.app/example/issue/OPE-12',
      },
      estimate: '5',
    },
  },
  extraOutputFields: [
    { key: 'storyId', label: 'Story ID', type: 'string' },
    { key: 'storyTitle', label: 'Story Title', type: 'string' },
    { key: 'storyKey', label: 'Tracker Issue Key', type: 'string' },
    { key: 'storyUrl', label: 'Tracker Issue URL', type: 'string' },
    { key: 'estimate', label: 'Agreed Estimate', type: 'string' },
  ],
});

export const actionItemCreatedTrigger = makeWebhookTrigger({
  key: 'action_item_created',
  event: 'action_item.created',
  noun: 'Action Item',
  label: 'Action Item Created',
  description: 'Triggers when an action item is created in a retrospective, health check, or sprint review.',
  allowMeetingTypeFilter: true,
  sample: {
    id: '5f0c3c3e-8a6f-4d6e-9d2b-0c1d6b0f6a05',
    event: 'action_item.created',
    createdAt: '2026-12-15T11:15:00.000Z',
    organizationId: '7a1f2b34-5c6d-4e7f-8091-a2b3c4d5e6f7',
    meetingId: '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
    meetingType: 'retrospective',
    meetingName: 'Sprint 42 Retrospective',
    meetingUrl: 'https://app.open-scrum.com/retrospectives/5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
    teamId: null,
    actionItemId: '9c8d7e6f-5a4b-4c3d-8e2f-1a0b9c8d7e6f',
    actionItemTitle: 'Book a room for the demo',
    ownerId: '9a2f4d3e-6b1c-4e8a-8f5d-7c3b2a1e0d99',
    ownerName: 'Alex',
    data: {
      meeting: {
        id: '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
        type: 'retrospective',
        name: 'Sprint 42 Retrospective',
        teamId: null,
        url: 'https://app.open-scrum.com/retrospectives/5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
      },
      actionItem: {
        id: '9c8d7e6f-5a4b-4c3d-8e2f-1a0b9c8d7e6f',
        title: 'Book a room for the demo',
        owner: { id: '9a2f4d3e-6b1c-4e8a-8f5d-7c3b2a1e0d99', name: 'Alex' },
      },
    },
  },
  extraOutputFields: [
    { key: 'actionItemId', label: 'Action Item ID', type: 'string' },
    { key: 'actionItemTitle', label: 'Action Item Title', type: 'string' },
    { key: 'ownerId', label: 'Owner ID', type: 'string' },
    { key: 'ownerName', label: 'Owner Name', type: 'string' },
    { key: 'area', label: 'Health Check Area', type: 'string' },
  ],
});

export const refinementOutcomeRecordedTrigger = makeWebhookTrigger({
  key: 'refinement_outcome_recorded',
  event: 'refinement.outcome_recorded',
  noun: 'Refinement Outcome',
  label: 'Refinement Outcome Recorded',
  description: 'Triggers when a story’s outcome (Ready, Needs work, or Split) is recorded in a refinement meeting.',
  sample: {
    id: '5f0c3c3e-8a6f-4d6e-9d2b-0c1d6b0f6a06',
    event: 'refinement.outcome_recorded',
    createdAt: '2026-12-15T14:20:00.000Z',
    organizationId: '7a1f2b34-5c6d-4e7f-8091-a2b3c4d5e6f7',
    meetingId: '3a4b5c6d-7e8f-4a1b-9c2d-3e4f5a6b7c8d',
    meetingType: 'refinement',
    meetingName: 'Backlog Refinement',
    meetingUrl: 'https://app.open-scrum.com/refinement/3a4b5c6d-7e8f-4a1b-9c2d-3e4f5a6b7c8d',
    teamId: null,
    storyId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
    storyTitle: 'As a user I can reset my password',
    storyKey: null,
    storyUrl: null,
    outcome: 'split',
    splitTitles: ['Email the reset link', 'Choose a new password'],
    data: {
      meeting: {
        id: '3a4b5c6d-7e8f-4a1b-9c2d-3e4f5a6b7c8d',
        type: 'refinement',
        name: 'Backlog Refinement',
        teamId: null,
        url: 'https://app.open-scrum.com/refinement/3a4b5c6d-7e8f-4a1b-9c2d-3e4f5a6b7c8d',
      },
      story: {
        id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
        title: 'As a user I can reset my password',
        key: null,
        url: null,
      },
      outcome: 'split',
      splitTitles: ['Email the reset link', 'Choose a new password'],
    },
  },
  extraOutputFields: [
    { key: 'storyId', label: 'Story ID', type: 'string' },
    { key: 'storyTitle', label: 'Story Title', type: 'string' },
    { key: 'storyKey', label: 'Tracker Issue Key', type: 'string' },
    { key: 'storyUrl', label: 'Tracker Issue URL', type: 'string' },
    { key: 'outcome', label: 'Outcome (ready, needs-work, split)', type: 'string' },
  ],
});

export const webhookTriggers = {
  [meetingCreatedTrigger.key]: meetingCreatedTrigger,
  [meetingArchivedTrigger.key]: meetingArchivedTrigger,
  [meetingRevealedTrigger.key]: meetingRevealedTrigger,
  [estimateAgreedTrigger.key]: estimateAgreedTrigger,
  [actionItemCreatedTrigger.key]: actionItemCreatedTrigger,
  [refinementOutcomeRecordedTrigger.key]: refinementOutcomeRecordedTrigger,
};
