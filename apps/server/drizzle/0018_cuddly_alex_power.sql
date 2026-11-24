ALTER TABLE "planning_votes" DROP CONSTRAINT "planning_votes_one_voter";--> statement-breakpoint
ALTER TABLE "planning_votes" DROP CONSTRAINT "planning_votes_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "refinement_checks" DROP CONSTRAINT "refinement_checks_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "retrospective_votes" DROP CONSTRAINT "retrospective_votes_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "refinement_checks" DROP CONSTRAINT "refinement_checks_story_id_user_id_pk";--> statement-breakpoint
ALTER TABLE "refinement_checks" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "retrospective_votes" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "refinement_checks" ADD COLUMN "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "planning_votes" ADD CONSTRAINT "planning_votes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_checks" ADD CONSTRAINT "refinement_checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retrospective_votes" ADD CONSTRAINT "retrospective_votes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refinement_checks" ADD CONSTRAINT "refinement_checks_story_user_unique" UNIQUE("story_id","user_id");--> statement-breakpoint
ALTER TABLE "planning_votes" ADD CONSTRAINT "planning_votes_one_voter" CHECK ("planning_votes"."user_id" is null or "planning_votes"."guest_id" is null);