ALTER TABLE "refinements" ADD COLUMN "facilitated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "refinements" ADD COLUMN "facilitator_id" uuid;--> statement-breakpoint
ALTER TABLE "refinements" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refinements" ADD CONSTRAINT "refinements_facilitator_id_users_id_fk" FOREIGN KEY ("facilitator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Meetings that already exist are run by whoever started them.
UPDATE "refinements" SET "facilitator_id" = "created_by";
