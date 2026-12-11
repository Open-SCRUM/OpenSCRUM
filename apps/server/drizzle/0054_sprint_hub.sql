CREATE TABLE "sprints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"team_id" uuid,
	"name" text NOT NULL,
	"goal" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"start_date" date,
	"end_date" date,
	"provider" text,
	"external_sprint_id" text,
	"board_id" text,
	"external_sprint_name" text,
	"created_by" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "capacity_plans" ADD COLUMN "hub_sprint_id" uuid;--> statement-breakpoint
ALTER TABLE "health_checks" ADD COLUMN "sprint_id" uuid;--> statement-breakpoint
ALTER TABLE "planning_sessions" ADD COLUMN "sprint_id" uuid;--> statement-breakpoint
ALTER TABLE "refinements" ADD COLUMN "sprint_id" uuid;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "sprint_id" uuid;--> statement-breakpoint
ALTER TABLE "sprint_reviews" ADD COLUMN "hub_sprint_id" uuid;--> statement-breakpoint
ALTER TABLE "standups" ADD COLUMN "sprint_id" uuid;--> statement-breakpoint
ALTER TABLE "sprints" ADD CONSTRAINT "sprints_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprints" ADD CONSTRAINT "sprints_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprints" ADD CONSTRAINT "sprints_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sprints_organization_id_idx" ON "sprints" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "sprints_team_id_idx" ON "sprints" USING btree ("team_id");--> statement-breakpoint
ALTER TABLE "capacity_plans" ADD CONSTRAINT "capacity_plans_hub_sprint_id_sprints_id_fk" FOREIGN KEY ("hub_sprint_id") REFERENCES "public"."sprints"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_checks" ADD CONSTRAINT "health_checks_sprint_id_sprints_id_fk" FOREIGN KEY ("sprint_id") REFERENCES "public"."sprints"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_sessions" ADD CONSTRAINT "planning_sessions_sprint_id_sprints_id_fk" FOREIGN KEY ("sprint_id") REFERENCES "public"."sprints"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinements" ADD CONSTRAINT "refinements_sprint_id_sprints_id_fk" FOREIGN KEY ("sprint_id") REFERENCES "public"."sprints"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD CONSTRAINT "retrospectives_sprint_id_sprints_id_fk" FOREIGN KEY ("sprint_id") REFERENCES "public"."sprints"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sprint_reviews" ADD CONSTRAINT "sprint_reviews_hub_sprint_id_sprints_id_fk" FOREIGN KEY ("hub_sprint_id") REFERENCES "public"."sprints"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standups" ADD CONSTRAINT "standups_sprint_id_sprints_id_fk" FOREIGN KEY ("sprint_id") REFERENCES "public"."sprints"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "capacity_plans_hub_sprint_id_idx" ON "capacity_plans" USING btree ("hub_sprint_id");--> statement-breakpoint
CREATE INDEX "health_checks_sprint_id_idx" ON "health_checks" USING btree ("sprint_id");--> statement-breakpoint
CREATE INDEX "planning_sessions_sprint_id_idx" ON "planning_sessions" USING btree ("sprint_id");--> statement-breakpoint
CREATE INDEX "refinements_sprint_id_idx" ON "refinements" USING btree ("sprint_id");--> statement-breakpoint
CREATE INDEX "retrospectives_sprint_id_idx" ON "retrospectives" USING btree ("sprint_id");--> statement-breakpoint
CREATE INDEX "sprint_reviews_hub_sprint_id_idx" ON "sprint_reviews" USING btree ("hub_sprint_id");--> statement-breakpoint
CREATE INDEX "standups_sprint_id_idx" ON "standups" USING btree ("sprint_id");