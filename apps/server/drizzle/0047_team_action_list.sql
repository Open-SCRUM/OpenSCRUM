CREATE TABLE "action_reminder_opt_outs" (
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "action_reminder_opt_outs_organization_id_user_id_pk" PRIMARY KEY("organization_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "standup_action_details" (
	"action_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"dropped_at" timestamp with time zone,
	"due_on" date,
	"reminded_on" date
);
--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD COLUMN "dropped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD COLUMN "due_on" date;--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD COLUMN "reminded_on" date;--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD COLUMN "send_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD COLUMN "sent_provider" text;--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD COLUMN "sent_issue_key" text;--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD COLUMN "sent_issue_url" text;--> statement-breakpoint
ALTER TABLE "health_check_actions" ADD COLUMN "send_error" text;--> statement-breakpoint
ALTER TABLE "retrospective_actions" ADD COLUMN "dropped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "retrospective_actions" ADD COLUMN "due_on" date;--> statement-breakpoint
ALTER TABLE "retrospective_actions" ADD COLUMN "reminded_on" date;--> statement-breakpoint
ALTER TABLE "action_reminder_opt_outs" ADD CONSTRAINT "action_reminder_opt_outs_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_reminder_opt_outs" ADD CONSTRAINT "action_reminder_opt_outs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_action_details" ADD CONSTRAINT "standup_action_details_action_id_standup_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."standup_actions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "standup_action_details" ADD CONSTRAINT "standup_action_details_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- An action item's owner is someone in its team (in the organisation, for an
-- organisation-wide meeting). When they leave the team, the team's items they
-- owned stay on its list with no owner; when they leave the organisation, all
-- of theirs there do. Leaving happens in several places (the team page,
-- leaving or being removed from the organisation, which also takes people out
-- of its teams), so these triggers do it whatever the way. A team being
-- deleted takes its members with it, but not out of the organisation: its
-- meetings become organisation-wide, where they can still own the items, so
-- then nothing changes. By the time this runs for such a member the team's
-- row is gone, whichever order the cascade ran in.
CREATE FUNCTION "unown_team_action_items"() RETURNS trigger AS $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM "teams" WHERE "id" = OLD."team_id") THEN
		RETURN OLD;
	END IF;
	UPDATE "retrospective_actions" a SET "owner_id" = NULL FROM "retrospectives" m
		WHERE m."id" = a."retrospective_id" AND m."team_id" = OLD."team_id" AND a."owner_id" = OLD."user_id";
	UPDATE "health_check_actions" a SET "owner_id" = NULL FROM "health_checks" m
		WHERE m."id" = a."health_check_id" AND m."team_id" = OLD."team_id" AND a."owner_id" = OLD."user_id";
	UPDATE "standup_actions" a SET "owner_id" = NULL FROM "standups" m
		WHERE m."id" = a."standup_id" AND m."team_id" = OLD."team_id" AND a."owner_id" = OLD."user_id";
	RETURN OLD;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "team_members_unown_action_items" AFTER DELETE ON "team_members" FOR EACH ROW EXECUTE FUNCTION "unown_team_action_items"();
--> statement-breakpoint
CREATE FUNCTION "unown_organisation_action_items"() RETURNS trigger AS $$
BEGIN
	UPDATE "retrospective_actions" SET "owner_id" = NULL
		WHERE "organization_id" = OLD."organization_id" AND "owner_id" = OLD."user_id";
	UPDATE "health_check_actions" SET "owner_id" = NULL
		WHERE "organization_id" = OLD."organization_id" AND "owner_id" = OLD."user_id";
	UPDATE "standup_actions" SET "owner_id" = NULL
		WHERE "organization_id" = OLD."organization_id" AND "owner_id" = OLD."user_id";
	RETURN OLD;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "members_unown_action_items" AFTER DELETE ON "members" FOR EACH ROW EXECUTE FUNCTION "unown_organisation_action_items"();