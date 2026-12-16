ALTER TABLE "ops_alert_acks" DROP CONSTRAINT "ops_alert_acks_rule_check";--> statement-breakpoint
ALTER TABLE "ops_alert_acks" DROP CONSTRAINT "ops_alert_acks_scope_check";--> statement-breakpoint
ALTER TABLE "ops_alert_events" DROP CONSTRAINT "ops_alert_events_rule_check";--> statement-breakpoint
ALTER TABLE "ops_alert_events" DROP CONSTRAINT "ops_alert_events_scope_check";--> statement-breakpoint
ALTER TABLE "ops_alert_states" DROP CONSTRAINT "ops_alert_states_rule_check";--> statement-breakpoint
ALTER TABLE "ops_alert_states" DROP CONSTRAINT "ops_alert_states_scope_check";--> statement-breakpoint
ALTER TABLE "ops_alert_acks" ADD CONSTRAINT "ops_alert_acks_rule_check" CHECK ("ops_alert_acks"."rule" ~ '^AL([1-9]|1[0-9]|2[0-2])$');--> statement-breakpoint
ALTER TABLE "ops_alert_acks" ADD CONSTRAINT "ops_alert_acks_scope_check" CHECK ("ops_alert_acks"."scope" ~ '^(cell|(market|adapter|class|place|target|metric|route):[a-z0-9][a-z0-9_.-]{0,63})$');--> statement-breakpoint
ALTER TABLE "ops_alert_events" ADD CONSTRAINT "ops_alert_events_rule_check" CHECK ("ops_alert_events"."rule" ~ '^AL([1-9]|1[0-9]|2[0-2])$');--> statement-breakpoint
ALTER TABLE "ops_alert_events" ADD CONSTRAINT "ops_alert_events_scope_check" CHECK ("ops_alert_events"."scope" ~ '^(cell|(market|adapter|class|place|target|metric|route):[a-z0-9][a-z0-9_.-]{0,63})$');--> statement-breakpoint
ALTER TABLE "ops_alert_states" ADD CONSTRAINT "ops_alert_states_rule_check" CHECK ("ops_alert_states"."rule" ~ '^AL([1-9]|1[0-9]|2[0-2])$');--> statement-breakpoint
ALTER TABLE "ops_alert_states" ADD CONSTRAINT "ops_alert_states_scope_check" CHECK ("ops_alert_states"."scope" ~ '^(cell|(market|adapter|class|place|target|metric|route):[a-z0-9][a-z0-9_.-]{0,63})$');