// Users are global; everything else belongs to an organisation. Every table
// added here must reference `organisations.id` through an `organization_id`
// column (the spelling Better Auth uses for its own tables). A self-hosted
// install simply has a single organisation.
export * from './api-token-schema.ts';
export * from './auth-schema.ts';
export * from './capacity-schema.ts';
export * from './error-schema.ts';
export * from './health-check-schema.ts';
export * from './instance-settings-schema.ts';
export * from './job-run-schema.ts';
export * from './planning-schema.ts';
export * from './realtime-schema.ts';
export * from './refinement-schema.ts';
export * from './retention-schema.ts';
export * from './retrospective-schema.ts';
export * from './sign-in-schema.ts';
export * from './standup-schema.ts';
export * from './team-schema.ts';
export * from './team-settings-schema.ts';
export * from './tracker-schema.ts';
export * from './timer-schema.ts';
export * from './webhook-schema.ts';
