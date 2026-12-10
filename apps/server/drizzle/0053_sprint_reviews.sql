-- contract: widens meeting_timers_kind_check and retention_skeletons_one_meeting to allow sprint reviews (strictly backward-compatible)
CREATE TABLE "sprint_review_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"sprint_review_id" uuid NOT NULL,
	"title" text NOT NULL,
	"owner_id" uuid,
	"done_at" timestamp with time zone,
	"dropped_at" timestamp with time zone,
	"due_on" date,
	"reminded_on" date,
	"send_claimed_at" timestamp with time zone,
	"sent_provider" text,
	"sent_issue_key" text,
	"sent_issue_url" text,
	"send_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sprint_review_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"sprint_review_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"author_id" uuid,
	"guest_author_id" uuid,
	"author_name" text NOT NULL,
	"text" text NOT NULL,
	"action_id" uuid,
	"send_claimed_at" timestamp with time zone,
	"sent_provider" text,
	"sent_issue_key" text,
	"sent_issue_url" text,
	"send_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sprint_review_feedback_one_author" CHECK ("sprint_review_feedback"."author_id" is null or "sprint_review_feedback"."guest_author_id" is null)
);
--> statement-breakpoint
CREATE TABLE "sprint_review_guests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"meeting_id" uuid NOT NULL,
	CONSTRAINT "sprint_review_guests_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "sprint_review_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"sprint_review_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"source" text,
	"external_id" text,
	"external_key" text,
	"external_url" text,
	"issue_type" text,
	"status" text,
	"labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"assignee" text,
	"presenter_id" uuid,
	"demoed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sprint_review_reactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"sprint_review_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"user_id" uuid,
	"guest_id" uuid,
	"reaction" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sprint_review_reactions_one_person" CHECK ("sprint_review_reactions"."user_id" is null or "sprint_review_reactions"."guest_id" is null)
);
--> statement-breakpoint
CREATE TABLE "sprint_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_by" uuid,
	"team_id" uuid,
	"provider" text,
	"sprint_id" text,
	"board_id" text,
	"sprint_name" text,
	"sprint_goal" text DEFAULT '' NOT NULL,
	"goal_outcome" text,
	"goal_notes" text DEFAULT '' NOT NULL,
	"current_item_id" uuid,
	"facilitated" boolean DEFAULT false NOT NULL,
	"facilitator_id" uuid,
	"archived_at" timestamp with time zone,
	"guest_link" text,
	"guest_link_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sprint_reviews_guest_link_unique" UNIQUE("guest_link")
);
--> statement-breakpoint
ALTER TABLE "retention_skeletons" DROP CONSTRAINT "retention_skeletons_one_meeting";--> statement-breakpoint
ALTER TABLE "meeting_timers" DROP CONSTRAINT "meeting_timers_kind_check";--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD COLUMN "sprint_review_id" uuid;--> statement-breakpoint
ALTER TABLE "sprint_review_actions" ADD CONSTRAINT "sprint_review_actions_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_actions" ADD CONSTRAINT "sprint_review_actions_sprint_review_id_sprint_reviews_id_fk" FOREIGN KEY ("sprint_review_id") REFERENCES "public"."sprint_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_actions" ADD CONSTRAINT "sprint_review_actions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_feedback" ADD CONSTRAINT "sprint_review_feedback_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_feedback" ADD CONSTRAINT "sprint_review_feedback_sprint_review_id_sprint_reviews_id_fk" FOREIGN KEY ("sprint_review_id") REFERENCES "public"."sprint_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_feedback" ADD CONSTRAINT "sprint_review_feedback_item_id_sprint_review_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."sprint_review_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_feedback" ADD CONSTRAINT "sprint_review_feedback_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_feedback" ADD CONSTRAINT "sprint_review_feedback_guest_author_id_sprint_review_guests_id_fk" FOREIGN KEY ("guest_author_id") REFERENCES "public"."sprint_review_guests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_feedback" ADD CONSTRAINT "sprint_review_feedback_action_id_sprint_review_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."sprint_review_actions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_guests" ADD CONSTRAINT "sprint_review_guests_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_guests" ADD CONSTRAINT "sprint_review_guests_meeting_id_sprint_reviews_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."sprint_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_items" ADD CONSTRAINT "sprint_review_items_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_items" ADD CONSTRAINT "sprint_review_items_sprint_review_id_sprint_reviews_id_fk" FOREIGN KEY ("sprint_review_id") REFERENCES "public"."sprint_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_items" ADD CONSTRAINT "sprint_review_items_presenter_id_users_id_fk" FOREIGN KEY ("presenter_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_reactions" ADD CONSTRAINT "sprint_review_reactions_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_reactions" ADD CONSTRAINT "sprint_review_reactions_sprint_review_id_sprint_reviews_id_fk" FOREIGN KEY ("sprint_review_id") REFERENCES "public"."sprint_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_reactions" ADD CONSTRAINT "sprint_review_reactions_item_id_sprint_review_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."sprint_review_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_reactions" ADD CONSTRAINT "sprint_review_reactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_review_reactions" ADD CONSTRAINT "sprint_review_reactions_guest_id_sprint_review_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."sprint_review_guests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_reviews" ADD CONSTRAINT "sprint_reviews_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_reviews" ADD CONSTRAINT "sprint_reviews_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_reviews" ADD CONSTRAINT "sprint_reviews_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_reviews" ADD CONSTRAINT "sprint_reviews_current_item_id_sprint_review_items_id_fk" FOREIGN KEY ("current_item_id") REFERENCES "public"."sprint_review_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_reviews" ADD CONSTRAINT "sprint_reviews_facilitator_id_users_id_fk" FOREIGN KEY ("facilitator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sprint_review_actions_review_id_idx" ON "sprint_review_actions" USING btree ("sprint_review_id");--> statement-breakpoint
CREATE INDEX "sprint_review_feedback_review_id_idx" ON "sprint_review_feedback" USING btree ("sprint_review_id");--> statement-breakpoint
CREATE INDEX "sprint_review_feedback_item_id_idx" ON "sprint_review_feedback" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "sprint_review_guests_meeting_id_idx" ON "sprint_review_guests" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "sprint_review_items_review_id_idx" ON "sprint_review_items" USING btree ("sprint_review_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sprint_review_items_external_idx" ON "sprint_review_items" USING btree ("sprint_review_id","source","external_id");--> statement-breakpoint
CREATE INDEX "sprint_review_reactions_review_id_idx" ON "sprint_review_reactions" USING btree ("sprint_review_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sprint_review_reactions_user_unique" ON "sprint_review_reactions" USING btree ("item_id","user_id","reaction");--> statement-breakpoint
CREATE UNIQUE INDEX "sprint_review_reactions_guest_unique" ON "sprint_review_reactions" USING btree ("item_id","guest_id","reaction");--> statement-breakpoint
CREATE INDEX "sprint_reviews_organization_id_idx" ON "sprint_reviews" USING btree ("organization_id");--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD CONSTRAINT "retention_skeletons_sprint_review_id_sprint_reviews_id_fk" FOREIGN KEY ("sprint_review_id") REFERENCES "public"."sprint_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD CONSTRAINT "retention_skeletons_sprint_review_unique" UNIQUE("sprint_review_id");--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD CONSTRAINT "retention_skeletons_one_meeting" CHECK (num_nonnulls("retention_skeletons"."planning_session_id", "retention_skeletons"."retrospective_id", "retention_skeletons"."refinement_id", "retention_skeletons"."health_check_id", "retention_skeletons"."sprint_review_id") = 1);--> statement-breakpoint
ALTER TABLE "meeting_timers" ADD CONSTRAINT "meeting_timers_kind_check" CHECK ("meeting_timers"."kind" in ('planning', 'retrospective', 'refinement', 'standup', 'sprint-review'));--> statement-breakpoint
CREATE TRIGGER "sprint_reviews_delete_timer" AFTER DELETE ON "sprint_reviews" FOR EACH ROW EXECUTE FUNCTION "delete_meeting_timer"('sprint-review');--> statement-breakpoint
CREATE OR REPLACE FUNCTION "unown_team_action_items"() RETURNS trigger AS $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM "teams" WHERE "id" = OLD."team_id") THEN
		RETURN OLD;
	END IF;
	UPDATE "retrospective_actions" a SET "owner_id" = NULL FROM "retrospectives" m
		WHERE m."id" = a."retrospective_id" AND m."team_id" = OLD."team_id" AND a."owner_id" = OLD."user_id";
	UPDATE "health_check_actions" a SET "owner_id" = NULL FROM "health_checks" m
		WHERE m."id" = a."health_check_id" AND m."team_id" = OLD."team_id" AND a."owner_id" = OLD."user_id";
	UPDATE "standup_actions" a SET "owner_id" = NULL FROM "standups" m
		WHERE m."id" = a."standup_id" AND m."team_id" = OLD."team_id" AND a."owner_id" = OLD."user_id";
	UPDATE "sprint_review_actions" a SET "owner_id" = NULL FROM "sprint_reviews" m
		WHERE m."id" = a."sprint_review_id" AND m."team_id" = OLD."team_id" AND a."owner_id" = OLD."user_id";
	RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "unown_organisation_action_items"() RETURNS trigger AS $$
BEGIN
	UPDATE "retrospective_actions" SET "owner_id" = NULL
		WHERE "organization_id" = OLD."organization_id" AND "owner_id" = OLD."user_id";
	UPDATE "health_check_actions" SET "owner_id" = NULL
		WHERE "organization_id" = OLD."organization_id" AND "owner_id" = OLD."user_id";
	UPDATE "standup_actions" SET "owner_id" = NULL
		WHERE "organization_id" = OLD."organization_id" AND "owner_id" = OLD."user_id";
	UPDATE "sprint_review_actions" SET "owner_id" = NULL
		WHERE "organization_id" = OLD."organization_id" AND "owner_id" = OLD."user_id";
	RETURN OLD;
END;
$$ LANGUAGE plpgsql;