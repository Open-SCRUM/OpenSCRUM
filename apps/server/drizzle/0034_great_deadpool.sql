ALTER TABLE "planning_sessions" ADD COLUMN "async_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "planning_sessions" ADD COLUMN "async_revealed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "planning_sessions" ADD COLUMN "async_reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "async_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "async_revealed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "async_reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "async_finished_by" uuid[] DEFAULT '{}'::uuid[] NOT NULL;