CREATE TABLE "retention_settings" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"days" integer DEFAULT 90 NOT NULL,
	"keep_skeleton" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "retention_skeletons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"planning_session_id" uuid,
	"retrospective_id" uuid,
	"refinement_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "retention_skeletons_planning_unique" UNIQUE("planning_session_id"),
	CONSTRAINT "retention_skeletons_retrospective_unique" UNIQUE("retrospective_id"),
	CONSTRAINT "retention_skeletons_refinement_unique" UNIQUE("refinement_id"),
	CONSTRAINT "retention_skeletons_one_meeting" CHECK (num_nonnulls("retention_skeletons"."planning_session_id", "retention_skeletons"."retrospective_id", "retention_skeletons"."refinement_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "retention_settings" ADD CONSTRAINT "retention_settings_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD CONSTRAINT "retention_skeletons_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD CONSTRAINT "retention_skeletons_planning_session_id_planning_sessions_id_fk" FOREIGN KEY ("planning_session_id") REFERENCES "public"."planning_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD CONSTRAINT "retention_skeletons_retrospective_id_retrospectives_id_fk" FOREIGN KEY ("retrospective_id") REFERENCES "public"."retrospectives"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD CONSTRAINT "retention_skeletons_refinement_id_refinements_id_fk" FOREIGN KEY ("refinement_id") REFERENCES "public"."refinements"("id") ON DELETE cascade ON UPDATE no action;