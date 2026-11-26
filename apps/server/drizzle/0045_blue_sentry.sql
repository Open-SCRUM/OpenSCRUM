CREATE TABLE "health_check_guests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"meeting_id" uuid NOT NULL,
	CONSTRAINT "health_check_guests_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "refinement_guests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"meeting_id" uuid NOT NULL,
	CONSTRAINT "refinement_guests_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "retrospective_guests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"meeting_id" uuid NOT NULL,
	CONSTRAINT "retrospective_guests_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "health_check_votes" ADD COLUMN "guest_id" uuid;--> statement-breakpoint
ALTER TABLE "health_checks" ADD COLUMN "guest_link" text;--> statement-breakpoint
ALTER TABLE "health_checks" ADD COLUMN "guest_link_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refinement_checks" ADD COLUMN "guest_id" uuid;--> statement-breakpoint
ALTER TABLE "refinements" ADD COLUMN "guest_link" text;--> statement-breakpoint
ALTER TABLE "refinements" ADD COLUMN "guest_link_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "retrospective_cards" ADD COLUMN "guest_author_id" uuid;--> statement-breakpoint
ALTER TABLE "retrospective_votes" ADD COLUMN "guest_id" uuid;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "guest_link" text;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "guest_link_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "health_check_guests" ADD CONSTRAINT "health_check_guests_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_check_guests" ADD CONSTRAINT "health_check_guests_meeting_id_health_checks_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."health_checks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_guests" ADD CONSTRAINT "refinement_guests_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_guests" ADD CONSTRAINT "refinement_guests_meeting_id_refinements_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."refinements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retrospective_guests" ADD CONSTRAINT "retrospective_guests_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retrospective_guests" ADD CONSTRAINT "retrospective_guests_meeting_id_retrospectives_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."retrospectives"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "health_check_guests_meeting_id_idx" ON "health_check_guests" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "refinement_guests_meeting_id_idx" ON "refinement_guests" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "retrospective_guests_meeting_id_idx" ON "retrospective_guests" USING btree ("meeting_id");--> statement-breakpoint
ALTER TABLE "health_check_votes" ADD CONSTRAINT "health_check_votes_guest_id_health_check_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."health_check_guests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_checks" ADD CONSTRAINT "refinement_checks_guest_id_refinement_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."refinement_guests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retrospective_cards" ADD CONSTRAINT "retrospective_cards_guest_author_id_retrospective_guests_id_fk" FOREIGN KEY ("guest_author_id") REFERENCES "public"."retrospective_guests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retrospective_votes" ADD CONSTRAINT "retrospective_votes_guest_id_retrospective_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."retrospective_guests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "retrospective_votes_guest_unique" ON "retrospective_votes" USING btree ("retrospective_id","guest_id","target_id");--> statement-breakpoint
ALTER TABLE "health_check_votes" ADD CONSTRAINT "health_check_votes_area_guest_unique" UNIQUE("area_id","guest_id");--> statement-breakpoint
ALTER TABLE "health_checks" ADD CONSTRAINT "health_checks_guest_link_unique" UNIQUE("guest_link");--> statement-breakpoint
ALTER TABLE "refinement_checks" ADD CONSTRAINT "refinement_checks_story_guest_unique" UNIQUE("story_id","guest_id");--> statement-breakpoint
ALTER TABLE "refinements" ADD CONSTRAINT "refinements_guest_link_unique" UNIQUE("guest_link");--> statement-breakpoint
ALTER TABLE "retrospectives" ADD CONSTRAINT "retrospectives_guest_link_unique" UNIQUE("guest_link");--> statement-breakpoint
ALTER TABLE "health_check_votes" ADD CONSTRAINT "health_check_votes_one_voter" CHECK ("health_check_votes"."user_id" is null or "health_check_votes"."guest_id" is null);--> statement-breakpoint
ALTER TABLE "refinement_checks" ADD CONSTRAINT "refinement_checks_one_person" CHECK ("refinement_checks"."user_id" is null or "refinement_checks"."guest_id" is null);--> statement-breakpoint
ALTER TABLE "retrospective_votes" ADD CONSTRAINT "retrospective_votes_one_voter" CHECK ("retrospective_votes"."user_id" is null or "retrospective_votes"."guest_id" is null);