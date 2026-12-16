-- The operator views' two roles granted again, exactly as `opsRoleStatements()` in
-- db/services/observability/grants.ts lists them (decision HKB1). Round 3c put
-- span_split_accounts_hour on the lists (CCO5) but 0066_round_3c granted nothing, so both roles were
-- refused it and /ops/dashboard answered 500. Each role loses every table privilege it held and is
-- granted its list again, in the migration's one transaction: safe to run twice, and on a database
-- whose grants already match the lists the only change is SELECT on span_split_accounts_hour.
-- No role is made where it exists, and no password is set or changed.
DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ops_reader') THEN CREATE ROLE "ops_reader" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS; END IF; END $$;--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "ops_reader";--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "telemetry_spans" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "telemetry_points" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "telemetry_rollups" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "telemetry_rollups_minute" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "telemetry_rollups_day" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "span_rollups_minute" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "span_rollups_hour" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "span_rollups_day" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "span_split_accounts_hour" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "slo_counts_minute" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "slo_counts_hour" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "slo_counts_day" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "load_15m" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "load_daily" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "rollup_watermarks" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "service_instances" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ("id", "at", "market", "port", "adapter", "kind", "model", "route", "attempt", "work", "population", "input_tokens", "cached_tokens", "cache_write_tokens", "output_tokens", "reasoning_tokens", "audio_seconds", "calls", "cost_micros", "unknown_reason", "cpu_seconds", "memory_gb_seconds") ON "cost_ledger" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ("market", "window_start", "known_micros", "unknown_calls", "population", "updated_at") ON "cost_spend_windows" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "cost_daily" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "cost_monthly" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "fixed_costs" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "vendor_invoices" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "kpi_daily" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "cohort_retention" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "turn_cost_daily" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "ops_alert_states" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "ops_alert_events" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ("id", "kind", "adapter", "noticed_at", "closed_at") ON "compliance_incidents" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ("id", "kind", "status", "market", "opened_at", "due_at", "closed_at") ON "rights_requests" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "control_plane_decisions" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ("kind", "status", "market", "spent_micros", "finished_at") ON "background_tasks" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ("market", "issued_by", "issued_at", "held_at", "accepted_at", "revoked_at", "expires_at") ON "beta_invites" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ("id", "chain_id", "seq", "at", "type", "tier", "market", "adapter", "reason_code") ON "audit_events" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ("seq", "at") ON "audit_checkpoints" TO "ops_reader";--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ops_person_reader') THEN CREATE ROLE "ops_person_reader" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS; END IF; END $$;--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "ops_person_reader";--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "telemetry_spans" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "telemetry_points" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "telemetry_rollups" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "telemetry_rollups_minute" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "telemetry_rollups_day" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "span_rollups_minute" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "span_rollups_hour" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "span_rollups_day" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "span_split_accounts_hour" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "slo_counts_minute" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "slo_counts_hour" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "slo_counts_day" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "load_15m" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "load_daily" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "rollup_watermarks" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "service_instances" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ("market", "window_start", "known_micros", "unknown_calls", "population", "updated_at") ON "cost_spend_windows" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "cost_daily" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "cost_monthly" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "fixed_costs" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "vendor_invoices" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "kpi_daily" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "cohort_retention" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "turn_cost_daily" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "ops_alert_states" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "ops_alert_events" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ("id", "kind", "adapter", "noticed_at", "closed_at") ON "compliance_incidents" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ("id", "kind", "status", "market", "opened_at", "due_at", "closed_at") ON "rights_requests" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "control_plane_decisions" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ("kind", "status", "market", "spent_micros", "finished_at") ON "background_tasks" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ("id", "chain_id", "seq", "at", "type", "tier", "market", "adapter", "reason_code") ON "audit_events" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ("seq", "at") ON "audit_checkpoints" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "cost_ledger" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ("id", "market", "issued_by", "issued_at", "held_at", "accepted_by", "accepted_at", "revoked_at", "expires_at") ON "beta_invites" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "usage_accounts" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "usage_days" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "delivered_messages" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "message_sources" TO "ops_person_reader";
