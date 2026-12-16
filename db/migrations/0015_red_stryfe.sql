CREATE TABLE "control_plane_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market" text NOT NULL,
	"port" text,
	"adapter" text,
	"rule" text,
	"policy_version" text NOT NULL,
	"outcome" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "control_plane_decisions_outcome_check" CHECK ("control_plane_decisions"."outcome" IN ('deny', 'require_approval', 'exception', 'error'))
);
--> statement-breakpoint
CREATE TABLE "control_plane_override_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"path" text NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "control_plane_override_audit_action_check" CHECK ("control_plane_override_audit"."action" IN ('set', 'unset')),
	CONSTRAINT "control_plane_override_audit_reason_check" CHECK ("control_plane_override_audit"."reason" <> '')
);
--> statement-breakpoint
CREATE TABLE "control_plane_overrides" (
	"path" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"reason" text NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "control_plane_overrides_path_check" CHECK ("control_plane_overrides"."path" <> ''),
	CONSTRAINT "control_plane_overrides_reason_check" CHECK ("control_plane_overrides"."reason" <> '')
);
--> statement-breakpoint
CREATE INDEX "control_plane_decisions_market_idx" ON "control_plane_decisions" USING btree ("market","created_at");--> statement-breakpoint
CREATE INDEX "control_plane_decisions_created_idx" ON "control_plane_decisions" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "control_plane_override_audit_path_idx" ON "control_plane_override_audit" USING btree ("path","created_at");