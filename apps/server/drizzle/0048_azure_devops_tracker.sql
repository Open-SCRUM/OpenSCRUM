ALTER TABLE "team_settings" ADD COLUMN "github_destination" jsonb;--> statement-breakpoint
ALTER TABLE "team_settings" ADD COLUMN "azure_destination" jsonb;--> statement-breakpoint
ALTER TABLE "tracker_connections" ADD COLUMN "project_scope" jsonb;--> statement-breakpoint
ALTER TABLE "tracker_connections" ADD COLUMN "azure_estimate_field" jsonb;