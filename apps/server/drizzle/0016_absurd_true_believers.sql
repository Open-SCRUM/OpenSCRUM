CREATE TABLE "planning_guests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "planning_guests_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "planning_votes" DROP CONSTRAINT "planning_votes_story_id_user_id_pk";--> statement-breakpoint
ALTER TABLE "planning_votes" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "organisations" ADD COLUMN "guest_links_allowed" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "planning_sessions" ADD COLUMN "guest_link" text;--> statement-breakpoint
ALTER TABLE "planning_votes" ADD COLUMN "guest_id" uuid;--> statement-breakpoint
ALTER TABLE "planning_guests" ADD CONSTRAINT "planning_guests_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_guests" ADD CONSTRAINT "planning_guests_session_id_planning_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."planning_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "planning_guests_session_id_idx" ON "planning_guests" USING btree ("session_id");--> statement-breakpoint
ALTER TABLE "planning_votes" ADD CONSTRAINT "planning_votes_guest_id_planning_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."planning_guests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_sessions" ADD CONSTRAINT "planning_sessions_guest_link_unique" UNIQUE("guest_link");--> statement-breakpoint
ALTER TABLE "planning_votes" ADD CONSTRAINT "planning_votes_story_user_unique" UNIQUE("story_id","user_id");--> statement-breakpoint
ALTER TABLE "planning_votes" ADD CONSTRAINT "planning_votes_story_guest_unique" UNIQUE("story_id","guest_id");--> statement-breakpoint
ALTER TABLE "planning_votes" ADD CONSTRAINT "planning_votes_one_voter" CHECK (("planning_votes"."user_id" is null) <> ("planning_votes"."guest_id" is null));