DROP INDEX "ml_feedback_record_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "devices_one_active_per_student_uidx" ON "devices" USING btree ("student_id") WHERE "devices"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "ml_feedback_record_uidx" ON "ml_feedback_events" USING btree ("record_id");