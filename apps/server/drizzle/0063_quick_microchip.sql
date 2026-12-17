CREATE TABLE "organisation_quotas" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"plan_label" text,
	"billing_status" text,
	"billing_summary" text,
	"max_teams" integer,
	"max_members" integer,
	"max_meetings" integer,
	"max_stories" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "organisation_quotas" ADD CONSTRAINT "organisation_quotas_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;