ALTER TABLE "planning_stories" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Sessions that already exist keep the order they have: stories were listed by when they were created.
UPDATE "planning_stories" SET "position" = "ordered"."position" FROM (SELECT "id", (row_number() OVER (PARTITION BY "session_id" ORDER BY "created_at", "id") - 1)::integer AS "position" FROM "planning_stories") AS "ordered" WHERE "planning_stories"."id" = "ordered"."id";
