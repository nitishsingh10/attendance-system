CREATE TABLE "student_calendar_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"student_id" uuid NOT NULL,
	"google_event_id" text NOT NULL,
	"summary" text NOT NULL,
	"description" text,
	"location" text,
	"start_time" timestamp with time zone NOT NULL,
	"end_time" timestamp with time zone NOT NULL,
	"is_all_day" boolean DEFAULT false NOT NULL,
	"html_link" text,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN "calendar_connected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN "last_calendar_sync_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "student_calendar_events" ADD CONSTRAINT "student_calendar_events_student_id_users_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "student_calendar_events_uidx" ON "student_calendar_events" USING btree ("student_id","google_event_id");--> statement-breakpoint
CREATE INDEX "student_calendar_events_start_idx" ON "student_calendar_events" USING btree ("start_time");