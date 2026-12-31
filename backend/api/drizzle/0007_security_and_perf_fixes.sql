ALTER TABLE "users" ADD COLUMN "token_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX "attendance_student_idx" ON "attendance_records" USING btree ("student_id");--> statement-breakpoint
WITH ranked_by_key AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY public_key_pem ORDER BY registered_at ASC, id ASC) AS rn
  FROM devices
  WHERE status = 'active'
),
ranked_by_fp AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY device_fingerprint ORDER BY registered_at ASC, id ASC) AS rn
  FROM devices
  WHERE status = 'active'
)
UPDATE devices
SET status = 'revoked',
    revoked_at = NOW(),
    revoked_reason = COALESCE(revoked_reason, 'Revoked duplicate active device binding during H2 migration')
WHERE id IN (
  SELECT id FROM ranked_by_key WHERE rn > 1
  UNION
  SELECT id FROM ranked_by_fp WHERE rn > 1
);--> statement-breakpoint
CREATE UNIQUE INDEX "devices_active_key" ON "devices" USING btree ("public_key_pem") WHERE "devices"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "devices_active_fp" ON "devices" USING btree ("device_fingerprint") WHERE "devices"."status" = 'active';