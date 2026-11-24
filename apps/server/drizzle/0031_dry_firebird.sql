CREATE TABLE "realtime_presence" (
	"channel" text NOT NULL,
	"user_id" text NOT NULL,
	"instance_id" text NOT NULL,
	"name" text NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "realtime_presence_channel_user_id_instance_id_pk" PRIMARY KEY("channel","user_id","instance_id")
);
--> statement-breakpoint
CREATE INDEX "realtime_presence_last_seen_idx" ON "realtime_presence" USING btree ("last_seen");