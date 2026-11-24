ALTER TABLE "organisations" ADD COLUMN "default_cards" text[];--> statement-breakpoint
ALTER TABLE "planning_sessions" ADD COLUMN "cards" text[] DEFAULT '{0,1,2,3,5,8,13,21}'::text[] NOT NULL;