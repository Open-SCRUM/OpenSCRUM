ALTER TABLE "health_checks" ADD COLUMN "async_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "health_checks" ADD COLUMN "async_revealed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "health_checks" ADD COLUMN "async_reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refinements" ADD COLUMN "async_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refinements" ADD COLUMN "async_revealed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refinements" ADD COLUMN "async_reminded_at" timestamp with time zone;