CREATE TABLE "meeting_timers" (
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"meeting_id" uuid NOT NULL,
	"ends_at" timestamp with time zone,
	"remaining_ms" integer,
	"started_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_timers_organization_id_kind_meeting_id_pk" PRIMARY KEY("organization_id","kind","meeting_id"),
	CONSTRAINT "meeting_timers_kind_check" CHECK ("meeting_timers"."kind" in ('planning', 'retrospective', 'refinement')),
	CONSTRAINT "meeting_timers_state_check" CHECK (("meeting_timers"."ends_at" is null) <> ("meeting_timers"."remaining_ms" is null))
);
--> statement-breakpoint
ALTER TABLE "meeting_timers" ADD CONSTRAINT "meeting_timers_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_timers" ADD CONSTRAINT "meeting_timers_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- A timer belongs to a meeting in one of three tables, so it cannot be a
-- foreign key. These triggers delete it when its meeting is deleted, whatever
-- deletes it (the person, retention, or an organisation being removed).
CREATE FUNCTION "delete_meeting_timer"() RETURNS trigger AS $$
BEGIN
	DELETE FROM "meeting_timers" WHERE "kind" = TG_ARGV[0] AND "meeting_id" = OLD."id";
	RETURN OLD;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "planning_sessions_delete_timer" AFTER DELETE ON "planning_sessions" FOR EACH ROW EXECUTE FUNCTION "delete_meeting_timer"('planning');
--> statement-breakpoint
CREATE TRIGGER "retrospectives_delete_timer" AFTER DELETE ON "retrospectives" FOR EACH ROW EXECUTE FUNCTION "delete_meeting_timer"('retrospective');
--> statement-breakpoint
CREATE TRIGGER "refinements_delete_timer" AFTER DELETE ON "refinements" FOR EACH ROW EXECUTE FUNCTION "delete_meeting_timer"('refinement');
