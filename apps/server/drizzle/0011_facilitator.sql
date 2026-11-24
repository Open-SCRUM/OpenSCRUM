ALTER TABLE "planning_sessions" ADD COLUMN "facilitated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "planning_sessions" ADD COLUMN "facilitator_id" uuid;--> statement-breakpoint
ALTER TABLE "planning_sessions" ADD COLUMN "facilitator_votes" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "planning_sessions" ADD CONSTRAINT "planning_sessions_facilitator_id_users_id_fk" FOREIGN KEY ("facilitator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Sessions that already exist are run by whoever started them.
UPDATE "planning_sessions" SET "facilitator_id" = "created_by";
