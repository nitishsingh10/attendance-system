ALTER TABLE "attendance_records" ADD COLUMN "gps_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance_records" ADD COLUMN "gps_distance_meters" real;--> statement-breakpoint
ALTER TABLE "attendance_records" ADD COLUMN "ultrasonic_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attendance_records" ADD COLUMN "ultrasonic_confidence" real;--> statement-breakpoint
ALTER TABLE "classrooms" ADD COLUMN "latitude" double precision;--> statement-breakpoint
ALTER TABLE "classrooms" ADD COLUMN "longitude" double precision;--> statement-breakpoint
ALTER TABLE "classrooms" ADD COLUMN "geofence_radius_meters" integer DEFAULT 150 NOT NULL;--> statement-breakpoint
ALTER TABLE "system_settings" ADD COLUMN "geofence_required" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "system_settings" ADD COLUMN "ultrasonic_required" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "system_settings" ADD COLUMN "campus_latitude" double precision;--> statement-breakpoint
ALTER TABLE "system_settings" ADD COLUMN "campus_longitude" double precision;--> statement-breakpoint
ALTER TABLE "system_settings" ADD COLUMN "campus_radius_meters" integer DEFAULT 400 NOT NULL;