CREATE TABLE "attendance_evidence" (
	"record_id" uuid PRIMARY KEY NOT NULL,
	"encrypted_image" text NOT NULL,
	"iv" text NOT NULL,
	"auth_tag" text NOT NULL,
	"mime_type" text DEFAULT 'image/jpeg' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attendance_evidence" ADD CONSTRAINT "attendance_evidence_record_id_attendance_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."attendance_records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_evidence_expires_idx" ON "attendance_evidence" USING btree ("expires_at");