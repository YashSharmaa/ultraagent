-- The vendor account alarm's claims (RAP4): each vendor's last "out" and "back" mail claimed in the
-- alerts' own run table, so replicas, or one restarted, send each once. A row names a vendor code alone.
ALTER TABLE "ops_alert_runs" DROP CONSTRAINT "ops_alert_runs_job_check";--> statement-breakpoint
ALTER TABLE "ops_alert_runs" ADD CONSTRAINT "ops_alert_runs_job_check" CHECK ("ops_alert_runs"."job" = 'alerts' OR "ops_alert_runs"."job" ~ '^account-(out|back):[a-z0-9][a-z0-9_.-]{0,63}$');