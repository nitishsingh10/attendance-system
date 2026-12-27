CREATE TABLE "ml_feedback_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"record_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"classroom_id" uuid,
	"initial_status" "attendance_status" NOT NULL,
	"faculty_decision" "attendance_status" NOT NULL,
	"reward" real NOT NULL,
	"face_confidence" real,
	"environment_confidence" real,
	"liveness_score" real,
	"template_updated" boolean DEFAULT false NOT NULL,
	"classroom_updated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_settings" (
	"id" text PRIMARY KEY DEFAULT 'global' NOT NULL,
	"ml_verification_enabled" boolean DEFAULT false NOT NULL,
	"ml_self_training_enabled" boolean DEFAULT false NOT NULL,
	"face_strong_threshold" real DEFAULT 0.44 NOT NULL,
	"face_borderline_threshold" real DEFAULT 0.34 NOT NULL,
	"face_hard_mismatch_threshold" real DEFAULT 0.2 NOT NULL,
	"env_context_threshold" real DEFAULT 0.52 NOT NULL,
	"liveness_pass_threshold" real DEFAULT 0.6 NOT NULL,
	"last_calibrated_at" timestamp with time zone,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "biometric_templates" ADD COLUMN "encrypted_baseline_embedding" text;--> statement-breakpoint
ALTER TABLE "biometric_templates" ADD COLUMN "baseline_iv" text;--> statement-breakpoint
ALTER TABLE "biometric_templates" ADD COLUMN "baseline_auth_tag" text;--> statement-breakpoint
ALTER TABLE "biometric_templates" ADD COLUMN "samples_count" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "ml_feedback_events" ADD CONSTRAINT "ml_feedback_events_record_id_attendance_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."attendance_records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ml_feedback_events" ADD CONSTRAINT "ml_feedback_events_session_id_attendance_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."attendance_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ml_feedback_events" ADD CONSTRAINT "ml_feedback_events_student_id_users_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ml_feedback_events" ADD CONSTRAINT "ml_feedback_events_classroom_id_classrooms_id_fk" FOREIGN KEY ("classroom_id") REFERENCES "public"."classrooms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_settings" ADD CONSTRAINT "system_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ml_feedback_record_idx" ON "ml_feedback_events" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "ml_feedback_created_idx" ON "ml_feedback_events" USING btree ("created_at");