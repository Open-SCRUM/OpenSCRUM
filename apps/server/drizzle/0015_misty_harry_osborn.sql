ALTER TABLE "tracker_connections" ADD COLUMN "method" text DEFAULT 'token' NOT NULL;--> statement-breakpoint
ALTER TABLE "tracker_connections" ADD COLUMN "encrypted_refresh_token" text;--> statement-breakpoint
ALTER TABLE "tracker_connections" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tracker_connections" ADD COLUMN "cloud_id" text;