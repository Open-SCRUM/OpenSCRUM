CREATE TABLE "confidence_vote_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"confidence_vote_id" uuid NOT NULL,
	"title" text NOT NULL,
	"owner_id" uuid,
	"done_at" timestamp with time zone,
	"dropped_at" timestamp with time zone,
	"due_on" date,
	"reminded_on" date,
	"send_claimed_at" timestamp with time zone,
	"sent_provider" text,
	"sent_issue_key" text,
	"sent_issue_url" text,
	"send_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "confidence_vote_ballots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"confidence_vote_id" uuid NOT NULL,
	"user_id" uuid,
	"guest_id" uuid,
	"planning_guest_id" uuid,
	"value" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "confidence_vote_ballots_vote_user_unique" UNIQUE("confidence_vote_id","user_id"),
	CONSTRAINT "confidence_vote_ballots_vote_guest_unique" UNIQUE("confidence_vote_id","guest_id"),
	CONSTRAINT "confidence_vote_ballots_vote_planning_guest_unique" UNIQUE("confidence_vote_id","planning_guest_id"),
	CONSTRAINT "confidence_vote_ballots_value_range" CHECK ("confidence_vote_ballots"."value" >= 1 and "confidence_vote_ballots"."value" <= 5),
	CONSTRAINT "confidence_vote_ballots_one_voter" CHECK (((case when "confidence_vote_ballots"."user_id" is not null then 1 else 0 end) + (case when "confidence_vote_ballots"."guest_id" is not null then 1 else 0 end) + (case when "confidence_vote_ballots"."planning_guest_id" is not null then 1 else 0 end)) <= 1)
);
--> statement-breakpoint
CREATE TABLE "confidence_vote_guests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"meeting_id" uuid NOT NULL,
	CONSTRAINT "confidence_vote_guests_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "confidence_vote_observers" (
	"organization_id" uuid NOT NULL,
	"confidence_vote_id" uuid NOT NULL,
	"user_id" uuid,
	"guest_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "confidence_vote_observers_vote_user_unique" UNIQUE("confidence_vote_id","user_id"),
	CONSTRAINT "confidence_vote_observers_vote_guest_unique" UNIQUE("confidence_vote_id","guest_id"),
	CONSTRAINT "confidence_vote_observers_one_person" CHECK (("confidence_vote_observers"."user_id" is null) <> ("confidence_vote_observers"."guest_id" is null))
);
--> statement-breakpoint
CREATE TABLE "confidence_vote_risks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"confidence_vote_id" uuid NOT NULL,
	"author_id" uuid,
	"guest_author_id" uuid,
	"planning_guest_author_id" uuid,
	"author_name" text NOT NULL,
	"text" text NOT NULL,
	"action_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "confidence_votes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prompt" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"team_id" uuid,
	"sprint_id" uuid,
	"planning_session_id" uuid,
	"capacity_plan_id" uuid,
	"facilitated" boolean DEFAULT false NOT NULL,
	"facilitator_id" uuid,
	"facilitator_votes" boolean DEFAULT true NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"revealed_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"guest_link" text,
	"guest_link_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "confidence_votes_guest_link_unique" UNIQUE("guest_link"),
	CONSTRAINT "confidence_votes_at_most_one_parent" CHECK ("confidence_votes"."planning_session_id" is null or "confidence_votes"."capacity_plan_id" is null)
);
--> statement-breakpoint
ALTER TABLE "confidence_vote_actions" ADD CONSTRAINT "confidence_vote_actions_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_actions" ADD CONSTRAINT "confidence_vote_actions_confidence_vote_id_confidence_votes_id_fk" FOREIGN KEY ("confidence_vote_id") REFERENCES "public"."confidence_votes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_actions" ADD CONSTRAINT "confidence_vote_actions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_ballots" ADD CONSTRAINT "confidence_vote_ballots_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_ballots" ADD CONSTRAINT "confidence_vote_ballots_confidence_vote_id_confidence_votes_id_fk" FOREIGN KEY ("confidence_vote_id") REFERENCES "public"."confidence_votes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_ballots" ADD CONSTRAINT "confidence_vote_ballots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_ballots" ADD CONSTRAINT "confidence_vote_ballots_guest_id_confidence_vote_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."confidence_vote_guests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_ballots" ADD CONSTRAINT "confidence_vote_ballots_planning_guest_id_planning_guests_id_fk" FOREIGN KEY ("planning_guest_id") REFERENCES "public"."planning_guests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_guests" ADD CONSTRAINT "confidence_vote_guests_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_guests" ADD CONSTRAINT "confidence_vote_guests_meeting_id_confidence_votes_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."confidence_votes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_observers" ADD CONSTRAINT "confidence_vote_observers_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_observers" ADD CONSTRAINT "confidence_vote_observers_confidence_vote_id_confidence_votes_id_fk" FOREIGN KEY ("confidence_vote_id") REFERENCES "public"."confidence_votes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_observers" ADD CONSTRAINT "confidence_vote_observers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_observers" ADD CONSTRAINT "confidence_vote_observers_guest_id_confidence_vote_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."confidence_vote_guests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_risks" ADD CONSTRAINT "confidence_vote_risks_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_risks" ADD CONSTRAINT "confidence_vote_risks_confidence_vote_id_confidence_votes_id_fk" FOREIGN KEY ("confidence_vote_id") REFERENCES "public"."confidence_votes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_risks" ADD CONSTRAINT "confidence_vote_risks_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_risks" ADD CONSTRAINT "confidence_vote_risks_guest_author_id_confidence_vote_guests_id_fk" FOREIGN KEY ("guest_author_id") REFERENCES "public"."confidence_vote_guests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_risks" ADD CONSTRAINT "confidence_vote_risks_planning_guest_author_id_planning_guests_id_fk" FOREIGN KEY ("planning_guest_author_id") REFERENCES "public"."planning_guests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_vote_risks" ADD CONSTRAINT "confidence_vote_risks_action_id_confidence_vote_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."confidence_vote_actions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_votes" ADD CONSTRAINT "confidence_votes_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_votes" ADD CONSTRAINT "confidence_votes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_votes" ADD CONSTRAINT "confidence_votes_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_votes" ADD CONSTRAINT "confidence_votes_sprint_id_sprints_id_fk" FOREIGN KEY ("sprint_id") REFERENCES "public"."sprints"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_votes" ADD CONSTRAINT "confidence_votes_planning_session_id_planning_sessions_id_fk" FOREIGN KEY ("planning_session_id") REFERENCES "public"."planning_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_votes" ADD CONSTRAINT "confidence_votes_capacity_plan_id_capacity_plans_id_fk" FOREIGN KEY ("capacity_plan_id") REFERENCES "public"."capacity_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confidence_votes" ADD CONSTRAINT "confidence_votes_facilitator_id_users_id_fk" FOREIGN KEY ("facilitator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "confidence_vote_actions_vote_id_idx" ON "confidence_vote_actions" USING btree ("confidence_vote_id");--> statement-breakpoint
CREATE INDEX "confidence_vote_ballots_vote_id_idx" ON "confidence_vote_ballots" USING btree ("confidence_vote_id");--> statement-breakpoint
CREATE INDEX "confidence_vote_guests_meeting_id_idx" ON "confidence_vote_guests" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "confidence_vote_risks_vote_id_idx" ON "confidence_vote_risks" USING btree ("confidence_vote_id");--> statement-breakpoint
CREATE INDEX "confidence_votes_organization_id_idx" ON "confidence_votes" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "confidence_votes_team_id_idx" ON "confidence_votes" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "confidence_votes_sprint_id_idx" ON "confidence_votes" USING btree ("sprint_id");--> statement-breakpoint
CREATE UNIQUE INDEX "confidence_votes_planning_session_id_idx" ON "confidence_votes" USING btree ("planning_session_id") WHERE "confidence_votes"."planning_session_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "confidence_votes_capacity_plan_id_idx" ON "confidence_votes" USING btree ("capacity_plan_id") WHERE "confidence_votes"."capacity_plan_id" is not null;