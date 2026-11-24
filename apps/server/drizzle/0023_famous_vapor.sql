ALTER TABLE "retrospective_actions" ADD COLUMN "send_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "retrospective_actions" ADD COLUMN "sent_provider" text;--> statement-breakpoint
ALTER TABLE "retrospective_actions" ADD COLUMN "sent_issue_key" text;--> statement-breakpoint
ALTER TABLE "retrospective_actions" ADD COLUMN "sent_issue_url" text;--> statement-breakpoint
ALTER TABLE "retrospective_actions" ADD COLUMN "send_error" text;--> statement-breakpoint
ALTER TABLE "tracker_connections" ADD COLUMN "action_destination" jsonb;