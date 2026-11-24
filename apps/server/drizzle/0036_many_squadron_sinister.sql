CREATE TABLE "capacity_additions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"external_key" text,
	"title" text NOT NULL,
	"estimate" text,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capacity_additions_plan_issue_unique" UNIQUE("plan_id","external_id")
);
--> statement-breakpoint
CREATE TABLE "capacity_availability" (
	"plan_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"days_away" double precision DEFAULT 0 NOT NULL,
	"percent" integer DEFAULT 100 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capacity_availability_plan_id_user_id_pk" PRIMARY KEY("plan_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "capacity_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"team_id" uuid,
	"sprint_key" text NOT NULL,
	"kind" text NOT NULL,
	"provider" text,
	"sprint_id" text,
	"board_id" text,
	"name" text NOT NULL,
	"start_date" date,
	"end_date" date,
	"velocity_overrides" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"manual_velocity" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "capacity_additions" ADD CONSTRAINT "capacity_additions_plan_id_capacity_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."capacity_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capacity_additions" ADD CONSTRAINT "capacity_additions_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capacity_additions" ADD CONSTRAINT "capacity_additions_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capacity_availability" ADD CONSTRAINT "capacity_availability_plan_id_capacity_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."capacity_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capacity_availability" ADD CONSTRAINT "capacity_availability_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capacity_availability" ADD CONSTRAINT "capacity_availability_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capacity_plans" ADD CONSTRAINT "capacity_plans_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capacity_plans" ADD CONSTRAINT "capacity_plans_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "capacity_additions_organization_id_idx" ON "capacity_additions" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "capacity_availability_user_id_idx" ON "capacity_availability" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "capacity_availability_organization_id_idx" ON "capacity_availability" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "capacity_plans_organization_id_idx" ON "capacity_plans" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "capacity_plans_team_sprint_idx" ON "capacity_plans" USING btree ("team_id","sprint_key") WHERE "capacity_plans"."team_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "capacity_plans_organisation_sprint_idx" ON "capacity_plans" USING btree ("organization_id","sprint_key") WHERE "capacity_plans"."team_id" is null;