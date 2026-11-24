CREATE TABLE "refinement_checks" (
	"organization_id" uuid NOT NULL,
	"story_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"value" text NOT NULL,
	CONSTRAINT "refinement_checks_story_id_user_id_pk" PRIMARY KEY("story_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "refinement_criteria" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"story_id" uuid NOT NULL,
	"text" text NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refinement_stories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"refinement_id" uuid NOT NULL,
	"title" text NOT NULL,
	"source" text,
	"external_id" text,
	"external_key" text,
	"external_url" text,
	"description" text,
	"issue_type" text,
	"status" text,
	"labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"assignee" text,
	"refreshed_at" timestamp with time zone,
	"notes" text DEFAULT '' NOT NULL,
	"outcome" text,
	"split_titles" text[] DEFAULT '{}'::text[] NOT NULL,
	"revealed_at" timestamp with time zone,
	"planned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refinements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_by" uuid,
	"current_story_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "refinement_checks" ADD CONSTRAINT "refinement_checks_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_checks" ADD CONSTRAINT "refinement_checks_story_id_refinement_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."refinement_stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_checks" ADD CONSTRAINT "refinement_checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_criteria" ADD CONSTRAINT "refinement_criteria_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_criteria" ADD CONSTRAINT "refinement_criteria_story_id_refinement_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."refinement_stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD CONSTRAINT "refinement_stories_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_stories" ADD CONSTRAINT "refinement_stories_refinement_id_refinements_id_fk" FOREIGN KEY ("refinement_id") REFERENCES "public"."refinements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinements" ADD CONSTRAINT "refinements_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinements" ADD CONSTRAINT "refinements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinements" ADD CONSTRAINT "refinements_current_story_id_refinement_stories_id_fk" FOREIGN KEY ("current_story_id") REFERENCES "public"."refinement_stories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "refinement_criteria_story_id_idx" ON "refinement_criteria" USING btree ("story_id");--> statement-breakpoint
CREATE INDEX "refinement_stories_refinement_id_idx" ON "refinement_stories" USING btree ("refinement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "refinement_stories_external_idx" ON "refinement_stories" USING btree ("refinement_id","source","external_id");--> statement-breakpoint
CREATE INDEX "refinements_organization_id_idx" ON "refinements" USING btree ("organization_id");