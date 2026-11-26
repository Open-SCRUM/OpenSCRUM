CREATE TABLE "chat_announcements" (
	"event" text NOT NULL,
	"meeting_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_announcements_event_meeting_id_pk" PRIMARY KEY("event","meeting_id")
);
--> statement-breakpoint
CREATE TABLE "team_chat_channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"url" text NOT NULL,
	"url_hint" text NOT NULL,
	"locale" text NOT NULL,
	"notify_started" boolean DEFAULT true NOT NULL,
	"notify_closing_soon" boolean DEFAULT true NOT NULL,
	"notify_ended" boolean DEFAULT true NOT NULL,
	"failing_since" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_chat_channels_team_id_unique" UNIQUE("team_id")
);
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ALTER COLUMN "webhook_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD COLUMN "chat_channel_id" uuid;--> statement-breakpoint
ALTER TABLE "team_chat_channels" ADD CONSTRAINT "team_chat_channels_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_chat_channels" ADD CONSTRAINT "team_chat_channels_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_chat_channels_organization_idx" ON "team_chat_channels" USING btree ("organization_id");--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_chat_channel_id_team_chat_channels_id_fk" FOREIGN KEY ("chat_channel_id") REFERENCES "public"."team_chat_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webhook_deliveries_chat_channel_idx" ON "webhook_deliveries" USING btree ("chat_channel_id","created_at");--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_one_target" CHECK (num_nonnulls("webhook_deliveries"."webhook_id", "webhook_deliveries"."chat_channel_id") = 1);