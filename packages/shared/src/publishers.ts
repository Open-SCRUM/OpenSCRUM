import { z } from 'zod';

/** Destinations a meeting summary can be published to. */
export const SUMMARY_PUBLISHERS = ['confluence', 'notion', 'linear'] as const;
export type SummaryPublisher = (typeof SUMMARY_PUBLISHERS)[number];

export const summaryPublisherNames: Record<SummaryPublisher, string> = {
  confluence: 'Confluence',
  notion: 'Notion',
  linear: 'Linear',
};

/** Whether a summary publisher can be used, needs reconnecting, or is unavailable. */
export type PublisherAvailability = 'ready' | 'reconnect' | 'unavailable';

/** What the Settings page is told when someone returns from Notion's OAuth consent screen. */
export type PublisherOAuthOutcome = 'connected' | 'cancelled' | 'failed' | 'not_admin';

/** Connecting Notion with an internal integration token instead of OAuth. */
export const connectNotionSchema = z.object({
  token: z.string().trim().min(1).max(500),
});

/** How Notion is connected for an organisation. Never includes the stored token. */
export type NotionConnectionView = {
  connected: boolean;
  label: string | null;
  method: 'token' | 'oauth' | null;
  /** Whether the instance has a Notion OAuth app configured, so "Connect with Notion" can be offered. */
  oauthAvailable: boolean;
};

/** Kinds of parent destination a Notion page can be created under. */
export const NOTION_TARGET_KINDS = ['page', 'database', 'data_source'] as const;
export type NotionTargetKind = (typeof NOTION_TARGET_KINDS)[number];

/** A Notion page or database (data source) that a summary can be published under. */
export type NotionTarget = {
  id: string;
  kind: NotionTargetKind;
  title: string;
};

/** Publishing a summary to Notion. Target is optional when updating an existing page. */
export const publishNotionSchema = z
  .object({
    targetType: z.enum(NOTION_TARGET_KINDS).optional(),
    targetId: z.string().trim().min(1).max(100).optional(),
  })
  .refine((data) => Boolean(data.targetType) === Boolean(data.targetId), {
    message: 'Provide both targetType and targetId, or neither.',
  });

/** Kinds of destination a Linear Document can be created in. */
export const LINEAR_DOCUMENT_TARGET_KINDS = ['project', 'workspace'] as const;
export type LinearDocumentTargetKind = (typeof LINEAR_DOCUMENT_TARGET_KINDS)[number];

/** A Linear project a summary document can be attached to. */
export type LinearDocumentProject = {
  id: string;
  name: string;
};

/** Publishing a summary as a Linear Document. Target is optional when updating an existing document. */
export const publishLinearDocumentSchema = z
  .object({
    targetType: z.enum(LINEAR_DOCUMENT_TARGET_KINDS).optional(),
    targetId: z.string().trim().min(1).max(100).nullable().optional(),
  })
  .refine(
    (data) => {
      if (data.targetType === 'project') return Boolean(data.targetId);
      if (data.targetType === 'workspace') return !data.targetId;
      return data.targetId === undefined;
    },
    { message: 'Choose a Linear project or the workspace.' },
  );

/** What the summary page needs for Notion publishing. */
export type NotionSummaryState = {
  state: PublisherAvailability;
  page: { url: string } | null;
  target: { targetType: NotionTargetKind; targetId: string } | null;
};

/** What the summary page needs for Linear Documents publishing. */
export type LinearDocumentSummaryState = {
  state: PublisherAvailability;
  document: { url: string } | null;
  target: { targetType: LinearDocumentTargetKind; targetId: string | null } | null;
};

/** Combined publisher state for a meeting summary page. */
export type MeetingPublishersState = {
  /** The team's most recently used publisher, if any. */
  preferred: SummaryPublisher | null;
  confluence: {
    state: PublisherAvailability;
    page: { url: string } | null;
    target: { spaceId: string; parentId: string | null } | null;
  };
  notion: NotionSummaryState;
  linear: LinearDocumentSummaryState;
};

/** Result of publishing or updating a summary page/document. */
export type PublishResult = {
  url: string;
  updated: boolean;
};
