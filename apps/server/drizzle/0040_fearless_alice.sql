CREATE TABLE "refinement_split_issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"story_id" uuid NOT NULL,
	"title" text NOT NULL,
	"source" text,
	"external_id" text,
	"external_key" text,
	"external_url" text,
	"create_claimed_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refinement_split_issues_story_title_unique" UNIQUE("story_id","title")
);
--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "tracker_title" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "tracker_description" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "tracker_labels" text[];--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "tracker_updated_at" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "synced_description" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "tracker_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "tracker_error" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "tracker_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD COLUMN "tracker_title" text;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD COLUMN "tracker_description" text;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD COLUMN "tracker_labels" text[];--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD COLUMN "tracker_updated_at" text;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD COLUMN "synced_description" text;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD COLUMN "tracker_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD COLUMN "tracker_error" text;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD COLUMN "tracker_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD COLUMN "sent_criteria" text;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD COLUMN "notes_comment_id" text;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD COLUMN "sent_notes" text;--> statement-breakpoint
ALTER TABLE "refinement_split_issues" ADD CONSTRAINT "refinement_split_issues_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_split_issues" ADD CONSTRAINT "refinement_split_issues_story_id_refinement_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."refinement_stories"("id") ON DELETE cascade ON UPDATE no action;