CREATE TABLE "instance_webhook_announcements" (
	"event" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instance_webhook_announcements_event_subject_id_pk" PRIMARY KEY("event","subject_id")
);
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "webhooks" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
-- Organisations and accounts made before instance webhooks existed are never announced.
INSERT INTO "instance_webhook_announcements" ("event", "subject_id") SELECT 'organisation.created', "id" FROM "organisations" ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "instance_webhook_announcements" ("event", "subject_id") SELECT 'user.signed_up', "id" FROM "users" ON CONFLICT DO NOTHING;
