CREATE TABLE "compliance_incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"markets" jsonb NOT NULL,
	"noticed_at" timestamp (3) with time zone NOT NULL,
	"summary" text NOT NULL,
	"opened_by" text NOT NULL,
	"opened_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp (3) with time zone,
	"closed_by" text,
	"closed_reason" text
);
--> statement-breakpoint
CREATE TABLE "compliance_signoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"obligation" text NOT NULL,
	"signed_by" text NOT NULL,
	"evidence" text NOT NULL,
	"expires_on" date NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp (3) with time zone,
	"revoked_by" text,
	"revoked_reason" text,
	CONSTRAINT "compliance_signoffs_text_check" CHECK ("compliance_signoffs"."obligation" <> '' AND "compliance_signoffs"."signed_by" <> '' AND "compliance_signoffs"."evidence" <> '')
);
--> statement-breakpoint
ALTER TABLE "control_plane_override_audit" DROP CONSTRAINT "control_plane_override_audit_action_check";--> statement-breakpoint
CREATE INDEX "compliance_incidents_opened_idx" ON "compliance_incidents" USING btree ("opened_at");--> statement-breakpoint
CREATE INDEX "compliance_signoffs_obligation_idx" ON "compliance_signoffs" USING btree ("obligation");--> statement-breakpoint
ALTER TABLE "control_plane_override_audit" ADD CONSTRAINT "control_plane_override_audit_action_check" CHECK ("control_plane_override_audit"."action" IN ('set', 'unset', 'signoff', 'signoff_revoked', 'incident_opened', 'incident_closed'));