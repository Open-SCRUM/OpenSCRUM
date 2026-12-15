import { apiUrl, requireUuid, validateIsoDate } from '../client.ts';
import type { Create } from '../types.ts';

interface CreateActionItemInput {
  retrospectiveId: string;
  title: string;
  ownerId?: string;
  dueOn?: string;
}

export const createActionItem: Create<CreateActionItemInput> = {
  key: 'create_action_item',
  noun: 'Action Item',
  display: {
    label: 'Add Action Item to Retrospective',
    description:
      'Adds an action item to a retrospective in the Discuss phase (requires a Read and write personal API token).',
    important: true,
  },
  operation: {
    inputFields: [
      {
        key: 'retrospectiveId',
        label: 'Retrospective ID',
        type: 'string',
        required: true,
        placeholder: '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
        helpText: 'UUID of the retrospective. Must currently be in the Discuss phase and not archived.',
      },
      {
        key: 'title',
        label: 'Action Item Title',
        type: 'string',
        required: true,
        placeholder: 'Automate release notes in CI',
        helpText: 'What needs to be done (1–200 characters).',
      },
      {
        key: 'ownerId',
        label: 'Owner User ID',
        type: 'string',
        required: false,
        placeholder: 'Optional user UUID',
        helpText: 'Optional UUID of the organisation/team member who owns this action item.',
      },
      {
        key: 'dueOn',
        label: 'Due Date',
        type: 'string',
        required: false,
        placeholder: '2026-12-31',
        helpText: 'Optional due date in YYYY-MM-DD format.',
      },
    ],
    perform: async (z, bundle) => {
      const retrospectiveId = requireUuid(bundle.inputData.retrospectiveId, 'Retrospective ID', z);
      const title = (bundle.inputData.title ?? '').trim();
      if (!title) {
        throw new z.errors.Error('Action Item Title is required.', 'InvalidInput', 400);
      }

      const ownerRaw = bundle.inputData.ownerId?.trim();
      const ownerId = ownerRaw ? requireUuid(ownerRaw, 'Owner User ID', z) : undefined;
      const dueRaw = bundle.inputData.dueOn?.trim();
      const dueOn = dueRaw ? validateIsoDate(dueRaw, 'Due Date', z) : undefined;

      await z.request({
        url: apiUrl(bundle, `/api/retrospectives/${retrospectiveId}/actions`),
        method: 'POST',
        body: {
          title,
          ...(ownerId ? { ownerId } : {}),
          ...(dueOn ? { dueOn } : {}),
        },
      });

      return {
        id: `${retrospectiveId}:${title}`,
        added: true,
        retrospectiveId,
        title,
        ownerId: ownerId ?? null,
        dueOn: dueOn ?? null,
      };
    },
    sample: {
      id: '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77:Automate release notes in CI',
      added: true,
      retrospectiveId: '5d1c7a52-8f0a-4c43-8e53-0c2f5b0f2a77',
      title: 'Automate release notes in CI',
      ownerId: '9a2f4d3e-6b1c-4e8a-8f5d-7c3b2a1e0d99',
      dueOn: '2026-12-31',
    },
    outputFields: [
      { key: 'added', label: 'Added', type: 'boolean' },
      { key: 'retrospectiveId', label: 'Retrospective ID', type: 'string' },
      { key: 'title', label: 'Action Item Title', type: 'string' },
      { key: 'ownerId', label: 'Owner User ID', type: 'string' },
      { key: 'dueOn', label: 'Due Date', type: 'string' },
    ],
  },
};
