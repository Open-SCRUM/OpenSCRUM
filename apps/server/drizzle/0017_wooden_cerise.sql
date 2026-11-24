ALTER TABLE "planning_stories" ADD COLUMN "estimate_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "estimate_error" text;--> statement-breakpoint
ALTER TABLE "tracker_connections" ADD COLUMN "oauth_write" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tracker_connections" ADD COLUMN "estimate_write_back" text DEFAULT 'off' NOT NULL;