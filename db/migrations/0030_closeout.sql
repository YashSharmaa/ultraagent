ALTER TABLE "compliance_cases" DROP CONSTRAINT "compliance_cases_signal_check";--> statement-breakpoint
ALTER TABLE "compliance_incidents" ADD COLUMN "kind" text DEFAULT 'breach' NOT NULL;--> statement-breakpoint
ALTER TABLE "compliance_incidents" ADD COLUMN "adapter" text;--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "age_asked_again_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "age_corrected_at" timestamp (3) with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "compliance_incidents_vendor_open_uidx" ON "compliance_incidents" USING btree ("adapter") WHERE "compliance_incidents"."kind" = 'vendor_account' AND "compliance_incidents"."closed_at" IS NULL;--> statement-breakpoint
ALTER TABLE "rights_requests" DROP COLUMN "not_before";--> statement-breakpoint
ALTER TABLE "compliance_cases" ADD CONSTRAINT "compliance_cases_signal_check" CHECK ("compliance_cases"."signal" IN ('clinician', 'work_inbox', 'age_below_line'));
--> statement-breakpoint
CREATE FUNCTION audit_subjects_refuse_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM audit_subject_keys
    WHERE subject_id = OLD.subject_id
      AND destroy_at IS NULL
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_subjects keeps a person''s link until their key has a date: % refused', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_subjects_keep_links
  BEFORE DELETE ON audit_subjects
  FOR EACH ROW EXECUTE FUNCTION audit_subjects_refuse_delete();
--> statement-breakpoint
CREATE FUNCTION audit_subject_keys_refuse_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.destroy_at IS NOT NULL THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_subject_keys keeps a key until it has a date: % refused', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_subject_keys_keep_keys
  BEFORE DELETE ON audit_subject_keys
  FOR EACH ROW EXECUTE FUNCTION audit_subject_keys_refuse_delete();
