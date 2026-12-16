CREATE TABLE "ops_alert_acks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule" text NOT NULL,
	"scope" text NOT NULL,
	"firing_since" timestamp (3) with time zone NOT NULL,
	"reason" text NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	"until" timestamp (3) with time zone NOT NULL,
	"lifted_at" timestamp (3) with time zone,
	CONSTRAINT "ops_alert_acks_rule_check" CHECK ("ops_alert_acks"."rule" ~ '^AL([1-9]|1[0-9]|2[01])$'),
	CONSTRAINT "ops_alert_acks_scope_check" CHECK ("ops_alert_acks"."scope" ~ '^(cell|(market|adapter|class|place|target|metric):[a-z0-9][a-z0-9_.-]{0,63})$'),
	CONSTRAINT "ops_alert_acks_reason_check" CHECK ("ops_alert_acks"."reason" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'),
	CONSTRAINT "ops_alert_acks_until_check" CHECK ("ops_alert_acks"."until" > "ops_alert_acks"."at" AND "ops_alert_acks"."until" <= "ops_alert_acks"."at" + interval '7 days')
);
--> statement-breakpoint
ALTER TABLE "ops_alert_events" DROP CONSTRAINT "ops_alert_events_rule_check";--> statement-breakpoint
ALTER TABLE "ops_alert_states" DROP CONSTRAINT "ops_alert_states_rule_check";--> statement-breakpoint
ALTER TABLE "beta_invites" ADD COLUMN "cohort" text;--> statement-breakpoint
ALTER TABLE "beta_invites" ADD COLUMN "window_days" integer;--> statement-breakpoint
ALTER TABLE "beta_invites" ADD COLUMN "noticed_soon_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "beta_invites" ADD COLUMN "noticed_last_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "errands" ADD COLUMN "due_on" date;--> statement-breakpoint
ALTER TABLE "errands" ADD COLUMN "due_said" text;--> statement-breakpoint
ALTER TABLE "errands" ADD COLUMN "owed_to" text;--> statement-breakpoint
ALTER TABLE "background_tasks" ADD COLUMN "pauses" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "ops_alert_acks_rule_idx" ON "ops_alert_acks" USING btree ("rule","scope","until");--> statement-breakpoint
ALTER TABLE "ops_alert_events" ADD CONSTRAINT "ops_alert_events_rule_check" CHECK ("ops_alert_events"."rule" ~ '^AL([1-9]|1[0-9]|2[01])$');--> statement-breakpoint
ALTER TABLE "ops_alert_states" ADD CONSTRAINT "ops_alert_states_rule_check" CHECK ("ops_alert_states"."rule" ~ '^AL([1-9]|1[0-9]|2[01])$');--> statement-breakpoint
ALTER TABLE "beta_invites" ADD CONSTRAINT "beta_invites_cohort_check" CHECK ("beta_invites"."cohort" is null or "beta_invites"."cohort" in ('investor', 'business', 'everyday'));--> statement-breakpoint
ALTER TABLE "beta_invites" ADD CONSTRAINT "beta_invites_window_check" CHECK ("beta_invites"."window_days" is null or "beta_invites"."window_days" between 1 and 90);--> statement-breakpoint
ALTER TABLE "errands" ADD CONSTRAINT "errands_due_said_check" CHECK ("errands"."due_said" IS NULL OR char_length("errands"."due_said") between 1 and 40);--> statement-breakpoint
ALTER TABLE "errands" ADD CONSTRAINT "errands_owed_to_check" CHECK ("errands"."owed_to" IS NULL OR char_length("errands"."owed_to") between 1 and 60);