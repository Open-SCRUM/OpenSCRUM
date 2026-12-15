CREATE TABLE "team_chat_bots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"external_team_id" text,
	"channel_id" text NOT NULL,
	"service_url" text,
	"bot_token" text,
	"bot_token_hint" text,
	"locale" text DEFAULT 'en-GB' NOT NULL,
	"standup_id" uuid,
	"standup_prompt_time" text,
	"standup_prompt_time_zone" text DEFAULT 'UTC' NOT NULL,
	"standup_prompt_weekdays_only" boolean DEFAULT true NOT NULL,
	"standup_post_summary" boolean DEFAULT true NOT NULL,
	"async_nudges" boolean DEFAULT true NOT NULL,
	"last_standup_prompt_day" date,
	"last_summary_day" date,
	"last_summary_message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_chat_bots_team_id_unique" UNIQUE("team_id")
);
--> statement-breakpoint
ALTER TABLE "team_chat_bots" ADD CONSTRAINT "team_chat_bots_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_chat_bots" ADD CONSTRAINT "team_chat_bots_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_chat_bots" ADD CONSTRAINT "team_chat_bots_standup_id_standups_id_fk" FOREIGN KEY ("standup_id") REFERENCES "public"."standups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_chat_bots_organization_idx" ON "team_chat_bots" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_chat_bots_provider_channel_idx" ON "team_chat_bots" USING btree ("provider","channel_id");