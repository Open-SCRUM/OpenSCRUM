CREATE TABLE "standup_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"standup_id" uuid NOT NULL,
	"day_id" uuid,
	"blocker_id" uuid,
	"title" text NOT NULL,
	"owner_id" uuid,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "standup_actions_blocker_id_unique" UNIQUE("blocker_id")
);
--> statement-breakpoint
CREATE TABLE "standup_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"day_id" uuid NOT NULL,
	"user_id" uuid,
	"answers" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "standup_answers_day_user_unique" UNIQUE("day_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "standup_blockers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"day_id" uuid NOT NULL,
	"user_id" uuid,
	"text" text NOT NULL,
	"issue_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "standup_days" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"standup_id" uuid NOT NULL,
	"day" date NOT NULL,
	"questions" jsonb NOT NULL,
	"shuffle_seed" integer NOT NULL,
	"live" boolean DEFAULT false NOT NULL,
	"speaker_id" uuid,
	"reduced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "standup_days_standup_day_unique" UNIQUE("standup_id","day")
);
--> statement-breakpoint
CREATE TABLE "standup_issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"day_id" uuid NOT NULL,
	"user_id" uuid,
	"provider" text NOT NULL,
	"issue_id" text NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "standup_issues_day_user_issue_unique" UNIQUE("day_id","user_id","provider","issue_id")
);
--> statement-breakpoint
CREATE TABLE "standups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"questions" jsonb NOT NULL,
	"speaking_order" text DEFAULT 'alphabetical' NOT NULL,
	"created_by" uuid,
	"facilitated" boolean DEFAULT false NOT NULL,
	"facilitator_id" uuid,
	"team_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "meeting_timers" DROP CONSTRAINT "meeting_timers_kind_check";--> statement-breakpoint
ALTER TABLE "standup_actions" ADD CONSTRAINT "standup_actions_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_actions" ADD CONSTRAINT "standup_actions_standup_id_standups_id_fk" FOREIGN KEY ("standup_id") REFERENCES "public"."standups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_actions" ADD CONSTRAINT "standup_actions_day_id_standup_days_id_fk" FOREIGN KEY ("day_id") REFERENCES "public"."standup_days"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_actions" ADD CONSTRAINT "standup_actions_blocker_id_standup_blockers_id_fk" FOREIGN KEY ("blocker_id") REFERENCES "public"."standup_blockers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_actions" ADD CONSTRAINT "standup_actions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_answers" ADD CONSTRAINT "standup_answers_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_answers" ADD CONSTRAINT "standup_answers_day_id_standup_days_id_fk" FOREIGN KEY ("day_id") REFERENCES "public"."standup_days"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_answers" ADD CONSTRAINT "standup_answers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_blockers" ADD CONSTRAINT "standup_blockers_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_blockers" ADD CONSTRAINT "standup_blockers_day_id_standup_days_id_fk" FOREIGN KEY ("day_id") REFERENCES "public"."standup_days"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_blockers" ADD CONSTRAINT "standup_blockers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_blockers" ADD CONSTRAINT "standup_blockers_issue_id_standup_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."standup_issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_days" ADD CONSTRAINT "standup_days_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_days" ADD CONSTRAINT "standup_days_standup_id_standups_id_fk" FOREIGN KEY ("standup_id") REFERENCES "public"."standups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_days" ADD CONSTRAINT "standup_days_speaker_id_users_id_fk" FOREIGN KEY ("speaker_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_issues" ADD CONSTRAINT "standup_issues_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_issues" ADD CONSTRAINT "standup_issues_day_id_standup_days_id_fk" FOREIGN KEY ("day_id") REFERENCES "public"."standup_days"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_issues" ADD CONSTRAINT "standup_issues_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standups" ADD CONSTRAINT "standups_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standups" ADD CONSTRAINT "standups_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standups" ADD CONSTRAINT "standups_facilitator_id_users_id_fk" FOREIGN KEY ("facilitator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standups" ADD CONSTRAINT "standups_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "standup_actions_standup_id_idx" ON "standup_actions" USING btree ("standup_id");--> statement-breakpoint
CREATE INDEX "standup_answers_organization_id_idx" ON "standup_answers" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "standup_blockers_day_id_idx" ON "standup_blockers" USING btree ("day_id");--> statement-breakpoint
CREATE INDEX "standup_days_organization_id_idx" ON "standup_days" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "standup_issues_day_id_idx" ON "standup_issues" USING btree ("day_id");--> statement-breakpoint
CREATE INDEX "standups_organization_id_idx" ON "standups" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "standups_team_id_idx" ON "standups" USING btree ("team_id");--> statement-breakpoint
ALTER TABLE "meeting_timers" ADD CONSTRAINT "meeting_timers_kind_check" CHECK ("meeting_timers"."kind" in ('planning', 'retrospective', 'refinement', 'standup'));--> statement-breakpoint
CREATE TRIGGER "standups_delete_timer" AFTER DELETE ON "standups" FOR EACH ROW EXECUTE FUNCTION "delete_meeting_timer"('standup');
