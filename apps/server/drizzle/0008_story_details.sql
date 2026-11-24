ALTER TABLE "planning_stories" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "issue_type" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "labels" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "assignee" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "refreshed_at" timestamp with time zone;