CREATE TABLE "tracker_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"site_url" text,
	"email" text,
	"encrypted_token" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "external_key" text;--> statement-breakpoint
ALTER TABLE "planning_stories" ADD COLUMN "external_url" text;--> statement-breakpoint
ALTER TABLE "tracker_connections" ADD CONSTRAINT "tracker_connections_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracker_connections" ADD CONSTRAINT "tracker_connections_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tracker_connections_organization_provider_idx" ON "tracker_connections" USING btree ("organization_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX "planning_stories_external_idx" ON "planning_stories" USING btree ("session_id","source","external_id");