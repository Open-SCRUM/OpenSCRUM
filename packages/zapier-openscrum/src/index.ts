import { addAuthHeaders, authentication, handleHttpErrors } from './authentication.ts';
import { createActionItem } from './creates/actionItem.ts';
import { addPlanningStoriesCreate, createPlanningSession } from './creates/planningSession.ts';
import {
  findPlanningSessions,
  findRefinements,
  findRetrospectives,
  getMeetingSummary,
  getRetrospectiveActionItems,
} from './searches/meetings.ts';
import { webhookTriggers } from './triggers/webhooks.ts';
import type { ZapierApp } from './types.ts';

export * from './client.ts';
export * from './types.ts';
export { addAuthHeaders, authentication, handleHttpErrors, testAuthentication } from './authentication.ts';
export { webhookTriggers } from './triggers/webhooks.ts';
export { addPlanningStoriesCreate, createPlanningSession } from './creates/planningSession.ts';
export { createActionItem } from './creates/actionItem.ts';
export {
  findPlanningSessions,
  findRefinements,
  findRetrospectives,
  getMeetingSummary,
  getRetrospectiveActionItems,
} from './searches/meetings.ts';

export const App: ZapierApp = {
  version: '0.1.0',
  platformVersion: '15.10.0',
  authentication,
  beforeRequest: [addAuthHeaders],
  afterResponse: [handleHttpErrors],
  triggers: {
    ...webhookTriggers,
  },
  creates: {
    [createPlanningSession.key]: createPlanningSession,
    [addPlanningStoriesCreate.key]: addPlanningStoriesCreate,
    [createActionItem.key]: createActionItem,
  },
  searches: {
    [findPlanningSessions.key]: findPlanningSessions,
    [findRetrospectives.key]: findRetrospectives,
    [findRefinements.key]: findRefinements,
    [getMeetingSummary.key]: getMeetingSummary,
    [getRetrospectiveActionItems.key]: getRetrospectiveActionItems,
  },
};

export default App;
