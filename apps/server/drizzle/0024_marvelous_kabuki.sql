ALTER TABLE "retrospectives" ADD COLUMN "facilitated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "facilitator_id" uuid;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD CONSTRAINT "retrospectives_facilitator_id_users_id_fk" FOREIGN KEY ("facilitator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;