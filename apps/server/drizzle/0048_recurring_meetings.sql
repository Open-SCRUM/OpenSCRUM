CREATE TABLE "recurring_meetings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"team_id" uuid,
	"name" text NOT NULL,
	"settings" jsonb NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"next_at" timestamp with time zone,
	"time_zone" text NOT NULL,
	"repeat_weeks" integer,
	"paused_at" timestamp with time zone,
	"created_by" uuid,
	"scheduled_from" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_meetings_repeat_weeks" CHECK ("recurring_meetings"."repeat_weeks" between 1 and 4)
);
--> statement-breakpoint
ALTER TABLE "health_checks" ADD COLUMN "series_id" uuid;--> statement-breakpoint
ALTER TABLE "health_checks" ADD COLUMN "scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "icebreaker" integer;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "series_id" uuid;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD COLUMN "scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "recurring_meetings" ADD CONSTRAINT "recurring_meetings_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_meetings" ADD CONSTRAINT "recurring_meetings_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_meetings" ADD CONSTRAINT "recurring_meetings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recurring_meetings_organization_id_idx" ON "recurring_meetings" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "recurring_meetings_scheduled_from_unique" ON "recurring_meetings" USING btree ("scheduled_from");--> statement-breakpoint
CREATE INDEX "recurring_meetings_next_at_idx" ON "recurring_meetings" USING btree ("next_at");--> statement-breakpoint
ALTER TABLE "health_checks" ADD CONSTRAINT "health_checks_series_id_recurring_meetings_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."recurring_meetings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retrospectives" ADD CONSTRAINT "retrospectives_series_id_recurring_meetings_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."recurring_meetings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "retrospectives_series_date_unique" ON "retrospectives" USING btree ("series_id","scheduled_for");--> statement-breakpoint
ALTER TABLE "health_checks" ADD CONSTRAINT "health_checks_series_date_unique" UNIQUE("series_id","scheduled_for");