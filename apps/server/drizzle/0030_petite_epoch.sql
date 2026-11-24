CREATE TABLE "health_check_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"health_check_id" uuid NOT NULL,
	"area_id" uuid,
	"title" text NOT NULL,
	"owner_id" uuid,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "health_check_areas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"health_check_id" uuid NOT NULL,
	"name" text NOT NULL,
	"green_text" text DEFAULT '' NOT NULL,
	"red_text" text DEFAULT '' NOT NULL,
	"position" integer NOT NULL,
	"notes" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "health_check_votes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"health_check_id" uuid NOT NULL,
	"area_id" uuid NOT NULL,
	"user_id" uuid,
	"rating" text NOT NULL,
	"trend" text,
	CONSTRAINT "health_check_votes_area_user_unique" UNIQUE("area_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "health_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_by" uuid,
	"phase" text DEFAULT 'setup' NOT NULL,
	"current_area_id" uuid,
	"facilitated" boolean DEFAULT false NOT NULL,
	"facilitator_id" uuid,
	"team_id" uuid,
	"archived_at" timestamp with time zone,
	"revealed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "retention_skeletons" DROP CONSTRAINT "retention_skeletons_one_meeting";--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD COLUMN "health_check_id" uuid;--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD CONSTRAINT "health_check_actions_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD CONSTRAINT "health_check_actions_health_check_id_health_checks_id_fk" FOREIGN KEY ("health_check_id") REFERENCES "public"."health_checks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD CONSTRAINT "health_check_actions_area_id_health_check_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."health_check_areas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD CONSTRAINT "health_check_actions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_check_areas" ADD CONSTRAINT "health_check_areas_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_check_areas" ADD CONSTRAINT "health_check_areas_health_check_id_health_checks_id_fk" FOREIGN KEY ("health_check_id") REFERENCES "public"."health_checks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_check_votes" ADD CONSTRAINT "health_check_votes_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_check_votes" ADD CONSTRAINT "health_check_votes_health_check_id_health_checks_id_fk" FOREIGN KEY ("health_check_id") REFERENCES "public"."health_checks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_check_votes" ADD CONSTRAINT "health_check_votes_area_id_health_check_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."health_check_areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_check_votes" ADD CONSTRAINT "health_check_votes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_checks" ADD CONSTRAINT "health_checks_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_checks" ADD CONSTRAINT "health_checks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_checks" ADD CONSTRAINT "health_checks_current_area_id_health_check_areas_id_fk" FOREIGN KEY ("current_area_id") REFERENCES "public"."health_check_areas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_checks" ADD CONSTRAINT "health_checks_facilitator_id_users_id_fk" FOREIGN KEY ("facilitator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_checks" ADD CONSTRAINT "health_checks_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "health_check_actions_health_check_id_idx" ON "health_check_actions" USING btree ("health_check_id");--> statement-breakpoint
CREATE INDEX "health_check_areas_health_check_id_idx" ON "health_check_areas" USING btree ("health_check_id");--> statement-breakpoint
CREATE INDEX "health_check_votes_health_check_id_idx" ON "health_check_votes" USING btree ("health_check_id");--> statement-breakpoint
CREATE INDEX "health_checks_organization_id_idx" ON "health_checks" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "health_checks_team_id_idx" ON "health_checks" USING btree ("team_id");--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD CONSTRAINT "retention_skeletons_health_check_id_health_checks_id_fk" FOREIGN KEY ("health_check_id") REFERENCES "public"."health_checks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD CONSTRAINT "retention_skeletons_health_check_unique" UNIQUE("health_check_id");--> statement-breakpoint
ALTER TABLE "retention_skeletons" ADD CONSTRAINT "retention_skeletons_one_meeting" CHECK (num_nonnulls("retention_skeletons"."planning_session_id", "retention_skeletons"."retrospective_id", "retention_skeletons"."refinement_id", "retention_skeletons"."health_check_id") = 1);