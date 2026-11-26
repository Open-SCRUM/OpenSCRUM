CREATE TABLE "planning_observers" (
	"organization_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"user_id" uuid,
	"guest_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "planning_observers_session_user_unique" UNIQUE("session_id","user_id"),
	CONSTRAINT "planning_observers_session_guest_unique" UNIQUE("session_id","guest_id"),
	CONSTRAINT "planning_observers_one_person" CHECK (("planning_observers"."user_id" is null) <> ("planning_observers"."guest_id" is null))
);
--> statement-breakpoint
ALTER TABLE "planning_observers" ADD CONSTRAINT "planning_observers_organization_id_organisations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organisations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_observers" ADD CONSTRAINT "planning_observers_session_id_planning_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."planning_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_observers" ADD CONSTRAINT "planning_observers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "planning_observers" ADD CONSTRAINT "planning_observers_guest_id_planning_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."planning_guests"("id") ON DELETE cascade ON UPDATE no action;