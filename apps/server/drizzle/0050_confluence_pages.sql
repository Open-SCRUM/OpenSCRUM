CREATE TABLE "confluence_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"meeting_type" text NOT NULL,
	"meeting_id" uuid NOT NULL,
	"day" text DEFAULT '' NOT NULL,
	"site" text NOT NULL,
	"page_id" text NOT NULL,
	"space_id" text NOT NULL,
	"url" text NOT NULL,
	"published_by" uuid,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "confluence_team_targets" (
	"team_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"site" text NOT NULL,
	"space_id" text NOT NULL,
	"parent_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "confluence_pages" ADD CONSTRAINT "confluence_pages_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confluence_pages" ADD CONSTRAINT "confluence_pages_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confluence_team_targets" ADD CONSTRAINT "confluence_team_targets_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confluence_team_targets" ADD CONSTRAINT "confluence_team_targets_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "confluence_pages_meeting_idx" ON "confluence_pages" USING btree ("organization_id","meeting_type","meeting_id","day");