CREATE TABLE "published_summaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"meeting_type" text NOT NULL,
	"meeting_id" uuid NOT NULL,
	"day" text DEFAULT '' NOT NULL,
	"workspace" text NOT NULL,
	"external_id" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"url" text NOT NULL,
	"published_by" uuid,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "publisher_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"workspace_id" text NOT NULL,
	"method" text DEFAULT 'token' NOT NULL,
	"encrypted_token" text NOT NULL,
	"encrypted_refresh_token" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "publisher_team_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"workspace" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "published_summaries" ADD CONSTRAINT "published_summaries_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "published_summaries" ADD CONSTRAINT "published_summaries_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publisher_connections" ADD CONSTRAINT "publisher_connections_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publisher_connections" ADD CONSTRAINT "publisher_connections_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publisher_team_targets" ADD CONSTRAINT "publisher_team_targets_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publisher_team_targets" ADD CONSTRAINT "publisher_team_targets_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "published_summaries_meeting_provider_idx" ON "published_summaries" USING btree ("organization_id","provider","meeting_type","meeting_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "publisher_connections_organization_provider_idx" ON "publisher_connections" USING btree ("organization_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX "publisher_team_targets_team_provider_idx" ON "publisher_team_targets" USING btree ("team_id","provider");