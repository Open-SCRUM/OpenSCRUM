ALTER TABLE "organisations" ADD COLUMN "encryption_salt" text;--> statement-breakpoint
ALTER TABLE "organisations" ADD COLUMN "encrypted_dek" text;--> statement-breakpoint
ALTER TABLE "organisations" ADD COLUMN "encryption_key_version" integer;--> statement-breakpoint
ALTER TABLE "refinement_split_issues" ADD COLUMN "title_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "refinement_split_issues_story_title_hash_unique" ON "refinement_split_issues" USING btree ("story_id","title_hash") WHERE "refinement_split_issues"."title_hash" is not null;