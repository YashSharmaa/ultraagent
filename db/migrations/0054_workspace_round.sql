CREATE TABLE "ops_alert_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule" text NOT NULL,
	"scope" text NOT NULL,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	"value" double precision,
	"traces" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"inhibited" boolean DEFAULT false NOT NULL,
	"chat_sent_at" timestamp (3) with time zone,
	"mail_sent_at" timestamp (3) with time zone,
	CONSTRAINT "ops_alert_events_rule_check" CHECK ("ops_alert_events"."rule" ~ '^AL([1-9]|1[0-8])$'),
	CONSTRAINT "ops_alert_events_scope_check" CHECK ("ops_alert_events"."scope" ~ '^(cell|(market|adapter|class|place|target|metric):[a-z0-9][a-z0-9_.-]{0,63})$'),
	CONSTRAINT "ops_alert_events_kind_check" CHECK ("ops_alert_events"."kind" IN ('fired', 'escalated', 'repeated', 'cleared')),
	CONSTRAINT "ops_alert_events_severity_check" CHECK ("ops_alert_events"."severity" IN ('page', 'ticket')),
	CONSTRAINT "ops_alert_events_traces_check" CHECK (jsonb_typeof("ops_alert_events"."traces") = 'array' AND jsonb_array_length("ops_alert_events"."traces") <= 3 AND "ops_alert_events"."traces"::text ~ '^\[("[a-f0-9]{32}"(, )?)*\]$')
);
--> statement-breakpoint
CREATE TABLE "ops_alert_runs" (
	"job" text PRIMARY KEY NOT NULL,
	"ran_at" timestamp (3) with time zone NOT NULL,
	"purged_at" timestamp (3) with time zone,
	CONSTRAINT "ops_alert_runs_job_check" CHECK ("ops_alert_runs"."job" = 'alerts')
);
--> statement-breakpoint
CREATE TABLE "ops_alert_states" (
	"rule" text NOT NULL,
	"scope" text NOT NULL,
	"firing" text,
	"since" timestamp (3) with time zone,
	"page_held_since" timestamp (3) with time zone,
	"ticket_held_since" timestamp (3) with time zone,
	"clear_since" timestamp (3) with time zone,
	"last_paged_at" timestamp (3) with time zone,
	"value" double precision,
	"evaluated_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "ops_alert_states_rule_scope_pk" PRIMARY KEY("rule","scope"),
	CONSTRAINT "ops_alert_states_rule_check" CHECK ("ops_alert_states"."rule" ~ '^AL([1-9]|1[0-8])$'),
	CONSTRAINT "ops_alert_states_scope_check" CHECK ("ops_alert_states"."scope" ~ '^(cell|(market|adapter|class|place|target|metric):[a-z0-9][a-z0-9_.-]{0,63})$'),
	CONSTRAINT "ops_alert_states_firing_check" CHECK ("ops_alert_states"."firing" IS NULL OR "ops_alert_states"."firing" IN ('page', 'ticket'))
);
--> statement-breakpoint
CREATE TABLE "code_recipe_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipe_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"run_key" text NOT NULL,
	"trigger" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"failure" text,
	"figures" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"made" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"digest" text NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp (3) with time zone,
	"started_at" timestamp (3) with time zone,
	"ended_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_recipe_runs_trigger_check" CHECK ("code_recipe_runs"."trigger" IN ('manual', 'automation', 'chain', 'routine')),
	CONSTRAINT "code_recipe_runs_status_check" CHECK ("code_recipe_runs"."status" IN ('queued', 'running', 'done', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "code_recipes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"market" text NOT NULL,
	"subject_hash" text NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"spec" jsonb NOT NULL,
	"files" jsonb NOT NULL,
	"task_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"digest" text NOT NULL,
	"granted_digest" text,
	"granted_at" timestamp (3) with time zone,
	"runs" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_run_at" timestamp (3) with time zone,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_recipes_status_check" CHECK ("code_recipes"."status" IN ('draft', 'active', 'paused', 'ended')),
	CONSTRAINT "code_recipes_name_check" CHECK (char_length("code_recipes"."name") between 1 and 60),
	CONSTRAINT "code_recipes_granted_check" CHECK ("code_recipes"."status" = 'draft' OR "code_recipes"."status" = 'ended' OR "code_recipes"."granted_digest" IS NOT NULL),
	CONSTRAINT "code_recipes_counts_check" CHECK ("code_recipes"."runs" >= 0 and "code_recipes"."failures" >= 0)
);
--> statement-breakpoint
CREATE TABLE "compute_jobs" (
	"task_id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"project_id" uuid,
	"continues_task_id" uuid,
	"base_snapshot_id" uuid,
	"result_snapshot_id" uuid,
	"started_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "compute_machines" (
	"name" text PRIMARY KEY NOT NULL,
	"adapter" text NOT NULL,
	"market" text NOT NULL,
	"conversation_id" uuid,
	"project_id" uuid,
	"task_id" uuid,
	"state" text DEFAULT 'claimed' NOT NULL,
	"claimed_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"deadline_at" timestamp (3) with time zone NOT NULL,
	"last_seen_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp (3) with time zone,
	"end_reason" text,
	CONSTRAINT "compute_machines_name_check" CHECK ("compute_machines"."name" ~ '^[0-9a-f]{32}$'),
	CONSTRAINT "compute_machines_end_check" CHECK (("compute_machines"."state" = 'ended') = ("compute_machines"."ended_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "compute_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"market" text NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"head_snapshot_id" uuid,
	"recipient" text NOT NULL,
	"sealed_identity" text,
	"last_used_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"quarantined_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "compute_projects_generation_check" CHECK ("compute_projects"."generation" >= 0)
);
--> statement-breakpoint
CREATE TABLE "compute_reaper_leases" (
	"cell" text PRIMARY KEY NOT NULL,
	"holder" text,
	"lease_until" timestamp (3) with time zone,
	"expired_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "compute_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"parent" integer NOT NULL,
	"branch" text,
	"object_key" text NOT NULL,
	"bytes" bigint NOT NULL,
	"sha256" text,
	"unsynced" boolean DEFAULT false NOT NULL,
	"task_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"refreshed_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "compute_snapshots_generation_check" CHECK ("compute_snapshots"."generation" > "compute_snapshots"."parent"),
	CONSTRAINT "compute_snapshots_sha_check" CHECK ("compute_snapshots"."sha256" IS NULL OR "compute_snapshots"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "compute_snapshots_branch_check" CHECK ("compute_snapshots"."branch" IS NULL OR "compute_snapshots"."branch" ~ '^[a-z0-9][a-z0-9-]{0,62}$')
);
--> statement-breakpoint
CREATE TABLE "cost_daily" (
	"day" text NOT NULL,
	"market" text NOT NULL,
	"population" text NOT NULL,
	"work" text NOT NULL,
	"port" text NOT NULL,
	"adapter" text NOT NULL,
	"kind" text NOT NULL,
	"model" text NOT NULL,
	"route" text NOT NULL,
	"attempt" text NOT NULL,
	"known_micros" bigint DEFAULT 0 NOT NULL,
	"unknown_calls" integer DEFAULT 0 NOT NULL,
	"no_response_calls" integer DEFAULT 0 NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"cached_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_write_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"reasoning_tokens" bigint DEFAULT 0 NOT NULL,
	"audio_seconds" double precision DEFAULT 0 NOT NULL,
	"cpu_seconds" double precision DEFAULT 0 NOT NULL,
	"memory_gb_seconds" double precision DEFAULT 0 NOT NULL,
	"person_fallback_calls" integer DEFAULT 0 NOT NULL,
	"accounts" integer,
	"people" integer,
	CONSTRAINT "cost_daily_day_market_population_work_port_adapter_kind_model_route_attempt_pk" PRIMARY KEY("day","market","population","work","port","adapter","kind","model","route","attempt"),
	CONSTRAINT "cost_daily_day_check" CHECK ("cost_daily"."day" ~ '^\d{4}-\d{2}-\d{2}$'),
	CONSTRAINT "cost_daily_market_code_check" CHECK (("cost_daily"."market" IS NULL OR "cost_daily"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_daily_population_code_check" CHECK (("cost_daily"."population" IS NULL OR "cost_daily"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_daily_work_code_check" CHECK (("cost_daily"."work" IS NULL OR "cost_daily"."work" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_daily_port_code_check" CHECK (("cost_daily"."port" IS NULL OR "cost_daily"."port" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_daily_adapter_code_check" CHECK (("cost_daily"."adapter" IS NULL OR "cost_daily"."adapter" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_daily_kind_code_check" CHECK (("cost_daily"."kind" IS NULL OR "cost_daily"."kind" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_daily_model_code_check" CHECK (("cost_daily"."model" IS NULL OR "cost_daily"."model" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_daily_route_code_check" CHECK (("cost_daily"."route" IS NULL OR "cost_daily"."route" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_daily_attempt_code_check" CHECK (("cost_daily"."attempt" IS NULL OR "cost_daily"."attempt" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "cost_monthly" (
	"month" text NOT NULL,
	"market" text NOT NULL,
	"population" text NOT NULL,
	"work_family" text NOT NULL,
	"adapter" text NOT NULL,
	"model" text NOT NULL,
	"known_micros" bigint DEFAULT 0 NOT NULL,
	"unknown_calls" integer DEFAULT 0 NOT NULL,
	"no_response_calls" integer DEFAULT 0 NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"cached_tokens" bigint DEFAULT 0 NOT NULL,
	"cache_write_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"reasoning_tokens" bigint DEFAULT 0 NOT NULL,
	"audio_seconds" double precision DEFAULT 0 NOT NULL,
	"cpu_seconds" double precision DEFAULT 0 NOT NULL,
	"memory_gb_seconds" double precision DEFAULT 0 NOT NULL,
	"accounts" integer,
	CONSTRAINT "cost_monthly_month_market_population_work_family_adapter_model_pk" PRIMARY KEY("month","market","population","work_family","adapter","model"),
	CONSTRAINT "cost_monthly_month_check" CHECK ("cost_monthly"."month" ~ '^\d{4}-\d{2}$'),
	CONSTRAINT "cost_monthly_market_code_check" CHECK (("cost_monthly"."market" IS NULL OR "cost_monthly"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_monthly_population_code_check" CHECK (("cost_monthly"."population" IS NULL OR "cost_monthly"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_monthly_work_code_check" CHECK (("cost_monthly"."work_family" IS NULL OR "cost_monthly"."work_family" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_monthly_adapter_code_check" CHECK (("cost_monthly"."adapter" IS NULL OR "cost_monthly"."adapter" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cost_monthly_model_code_check" CHECK (("cost_monthly"."model" IS NULL OR "cost_monthly"."model" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "fixed_costs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month" text NOT NULL,
	"vendor" text NOT NULL,
	"item" text NOT NULL,
	"market" text NOT NULL,
	"amount_micros" bigint NOT NULL,
	"currency" text NOT NULL,
	"usd_per_unit" double precision NOT NULL,
	"rate_read_on" text NOT NULL,
	"basis" text NOT NULL,
	"allocation" text NOT NULL,
	"source" text NOT NULL,
	"recorded_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fixed_costs_month_check" CHECK ("fixed_costs"."month" ~ '^\d{4}-\d{2}$'),
	CONSTRAINT "fixed_costs_vendor_code_check" CHECK (("fixed_costs"."vendor" IS NULL OR "fixed_costs"."vendor" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "fixed_costs_item_code_check" CHECK (("fixed_costs"."item" IS NULL OR "fixed_costs"."item" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "fixed_costs_market_code_check" CHECK (("fixed_costs"."market" IS NULL OR "fixed_costs"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "fixed_costs_currency_code_check" CHECK (("fixed_costs"."currency" IS NULL OR "fixed_costs"."currency" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "fixed_costs_rate_day_check" CHECK ("fixed_costs"."rate_read_on" ~ '^\d{4}-\d{2}-\d{2}$'),
	CONSTRAINT "fixed_costs_source_code_check" CHECK (("fixed_costs"."source" IS NULL OR "fixed_costs"."source" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "fixed_costs_development_check" CHECK ("fixed_costs"."basis" NOT IN ('development', 'metered_elsewhere') OR "fixed_costs"."allocation" = 'none')
);
--> statement-breakpoint
CREATE TABLE "vendor_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month" text NOT NULL,
	"vendor" text NOT NULL,
	"project" text NOT NULL,
	"amount_micros" bigint NOT NULL,
	"currency" text NOT NULL,
	"usd_per_unit" double precision NOT NULL,
	"rate_read_on" text NOT NULL,
	"source" text NOT NULL,
	"recorded_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_invoices_month_check" CHECK ("vendor_invoices"."month" ~ '^\d{4}-\d{2}$'),
	CONSTRAINT "vendor_invoices_vendor_code_check" CHECK (("vendor_invoices"."vendor" IS NULL OR "vendor_invoices"."vendor" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "vendor_invoices_project_code_check" CHECK (("vendor_invoices"."project" IS NULL OR "vendor_invoices"."project" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "vendor_invoices_currency_code_check" CHECK (("vendor_invoices"."currency" IS NULL OR "vendor_invoices"."currency" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "vendor_invoices_rate_day_check" CHECK ("vendor_invoices"."rate_read_on" ~ '^\d{4}-\d{2}-\d{2}$'),
	CONSTRAINT "vendor_invoices_source_code_check" CHECK (("vendor_invoices"."source" IS NULL OR "vendor_invoices"."source" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "cohort_retention" (
	"cohort_kind" text NOT NULL,
	"cohort" text NOT NULL,
	"market" text NOT NULL,
	"population" text NOT NULL,
	"size" integer DEFAULT 0 NOT NULL,
	"on_marks" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"on_or_after_marks" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cohort_retention_cohort_kind_cohort_market_population_pk" PRIMARY KEY("cohort_kind","cohort","market","population"),
	CONSTRAINT "cohort_retention_kind_check" CHECK ("cohort_retention"."cohort_kind" IN ('week', 'month', 'beta')),
	CONSTRAINT "cohort_retention_cohort_check" CHECK ("cohort_retention"."cohort" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "cohort_retention_market_check" CHECK (("cohort_retention"."market" IS NULL OR "cohort_retention"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "cohort_retention_population_check" CHECK (("cohort_retention"."population" IS NULL OR "cohort_retention"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "kpi_daily" (
	"day" text NOT NULL,
	"market" text NOT NULL,
	"population" text NOT NULL,
	"people_dau" integer DEFAULT 0 NOT NULL,
	"people_wau" integer DEFAULT 0 NOT NULL,
	"people_mau28" integer DEFAULT 0 NOT NULL,
	"accounts_dau" integer DEFAULT 0 NOT NULL,
	"accounts_wau" integer DEFAULT 0 NOT NULL,
	"accounts_mau28" integer DEFAULT 0 NOT NULL,
	"signups" integer DEFAULT 0 NOT NULL,
	"activations" integer DEFAULT 0 NOT NULL,
	"ttfv_scale" integer DEFAULT 3 NOT NULL,
	"ttfv_zero" bigint DEFAULT 0 NOT NULL,
	"ttfv_offset" integer DEFAULT 0 NOT NULL,
	"ttfv_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sessions" integer DEFAULT 0 NOT NULL,
	"engaged_sessions" integer DEFAULT 0 NOT NULL,
	"session_ms" bigint DEFAULT 0 NOT NULL,
	"active_minutes" integer DEFAULT 0 NOT NULL,
	"agent_ms" bigint DEFAULT 0 NOT NULL,
	"turns" integer DEFAULT 0 NOT NULL,
	"failed_turns" integer DEFAULT 0 NOT NULL,
	"inbound_by_kind" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tool_calls_by_family" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tasks_by_kind" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"value_events" integer DEFAULT 0 NOT NULL,
	"value_by_family" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"weekly_active_doers" integer DEFAULT 0 NOT NULL,
	"approvals_asked" integer DEFAULT 0 NOT NULL,
	"approvals_granted" integer DEFAULT 0 NOT NULL,
	"approvals_denied" integer DEFAULT 0 NOT NULL,
	"proactive_received" integer DEFAULT 0 NOT NULL,
	"proactive_answered" integer DEFAULT 0 NOT NULL,
	"browser_ms" bigint DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"cost_unknown_calls" integer DEFAULT 0 NOT NULL,
	"cost_people" integer DEFAULT 0 NOT NULL,
	"people_contributing" integer DEFAULT 0 NOT NULL,
	"accounts_contributing" integer DEFAULT 0 NOT NULL,
	"first_bubble_scale" integer DEFAULT 3 NOT NULL,
	"first_bubble_zero" bigint DEFAULT 0 NOT NULL,
	"first_bubble_offset" integer DEFAULT 0 NOT NULL,
	"first_bubble_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"first_ask_scale" integer DEFAULT 3 NOT NULL,
	"first_ask_zero" bigint DEFAULT 0 NOT NULL,
	"first_ask_offset" integer DEFAULT 0 NOT NULL,
	"first_ask_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"merged" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kpi_daily_day_market_population_pk" PRIMARY KEY("day","market","population"),
	CONSTRAINT "kpi_daily_day_check" CHECK ("kpi_daily"."day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "kpi_daily_market_check" CHECK (("kpi_daily"."market" IS NULL OR "kpi_daily"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "kpi_daily_population_check" CHECK (("kpi_daily"."population" IS NULL OR "kpi_daily"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "turn_cost_daily" (
	"day" text NOT NULL,
	"market" text NOT NULL,
	"population" text NOT NULL,
	"turn_kind" text NOT NULL,
	"cache" text NOT NULL,
	"turns" integer DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"unknown_calls" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "turn_cost_daily_day_market_population_turn_kind_cache_pk" PRIMARY KEY("day","market","population","turn_kind","cache"),
	CONSTRAINT "turn_cost_daily_day_check" CHECK ("turn_cost_daily"."day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "turn_cost_daily_market_check" CHECK (("turn_cost_daily"."market" IS NULL OR "turn_cost_daily"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "turn_cost_daily_population_check" CHECK (("turn_cost_daily"."population" IS NULL OR "turn_cost_daily"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "turn_cost_daily_kind_check" CHECK (("turn_cost_daily"."turn_kind" IS NULL OR "turn_cost_daily"."turn_kind" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "turn_cost_daily_cache_check" CHECK ("turn_cost_daily"."cache" IN ('cold', 'warm', 'none'))
);
--> statement-breakpoint
CREATE TABLE "load_15m" (
	"bucket" timestamp (3) with time zone NOT NULL,
	"market" text NOT NULL,
	"active_events" integer DEFAULT 0 NOT NULL,
	"model_calls" integer DEFAULT 0 NOT NULL,
	"tasks_started" integer DEFAULT 0 NOT NULL,
	"browsers_opened" integer DEFAULT 0 NOT NULL,
	"busiest_minute_turns" integer DEFAULT 0 NOT NULL,
	"max_turns_in_flight" integer DEFAULT 0 NOT NULL,
	"max_browsers_open" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "load_15m_bucket_market_pk" PRIMARY KEY("bucket","market"),
	CONSTRAINT "load_15m_market_check" CHECK (("load_15m"."market" IS NULL OR "load_15m"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "load_daily" (
	"day" timestamp (3) with time zone NOT NULL,
	"busiest_bucket" timestamp (3) with time zone NOT NULL,
	"market" text NOT NULL,
	"active_events" integer DEFAULT 0 NOT NULL,
	"model_calls" integer DEFAULT 0 NOT NULL,
	"tasks_started" integer DEFAULT 0 NOT NULL,
	"browsers_opened" integer DEFAULT 0 NOT NULL,
	"busiest_minute_turns" integer DEFAULT 0 NOT NULL,
	"max_turns_in_flight" integer DEFAULT 0 NOT NULL,
	"max_browsers_open" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"merged" boolean DEFAULT false NOT NULL,
	CONSTRAINT "load_daily_day_market_pk" PRIMARY KEY("day","market"),
	CONSTRAINT "load_daily_market_check" CHECK (("load_daily"."market" IS NULL OR "load_daily"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "telemetry_rollups_day" (
	"day" timestamp (3) with time zone NOT NULL,
	"name" text NOT NULL,
	"labels_key" text NOT NULL,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"count" bigint NOT NULL,
	"sum" double precision NOT NULL,
	"min" double precision NOT NULL,
	"max" double precision NOT NULL,
	"h_scale" integer DEFAULT 3 NOT NULL,
	"h_zero" bigint DEFAULT 0 NOT NULL,
	"h_offset" integer DEFAULT 0 NOT NULL,
	"h_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"merged" boolean DEFAULT false NOT NULL,
	CONSTRAINT "telemetry_rollups_day_day_name_labels_key_pk" PRIMARY KEY("day","name","labels_key"),
	CONSTRAINT "telemetry_rollups_day_name_check" CHECK (("telemetry_rollups_day"."name" IS NULL OR "telemetry_rollups_day"."name" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "telemetry_rollups_minute" (
	"minute" timestamp (3) with time zone NOT NULL,
	"name" text NOT NULL,
	"labels_key" text NOT NULL,
	"labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"count" bigint NOT NULL,
	"sum" double precision NOT NULL,
	"min" double precision NOT NULL,
	"max" double precision NOT NULL,
	"h_scale" integer DEFAULT 3 NOT NULL,
	"h_zero" bigint DEFAULT 0 NOT NULL,
	"h_offset" integer DEFAULT 0 NOT NULL,
	"h_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telemetry_rollups_minute_minute_name_labels_key_pk" PRIMARY KEY("minute","name","labels_key"),
	CONSTRAINT "telemetry_rollups_minute_name_check" CHECK (("telemetry_rollups_minute"."name" IS NULL OR "telemetry_rollups_minute"."name" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "rollup_watermarks" (
	"source" text PRIMARY KEY NOT NULL,
	"watermark" timestamp (3) with time zone NOT NULL,
	"last_run_ms" double precision,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rollup_watermarks_source_check" CHECK (("rollup_watermarks"."source" IS NULL OR "rollup_watermarks"."source" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "service_instances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"service_class" text NOT NULL,
	"instance" text NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"last_seen_at" timestamp (3) with time zone NOT NULL,
	"stopped_at" timestamp (3) with time zone,
	"last_heap_ratio" double precision,
	"last_memory_ratio" double precision,
	"previous_end" text NOT NULL,
	CONSTRAINT "service_instances_class_check" CHECK (("service_instances"."service_class" IS NULL OR "service_instances"."service_class" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "service_instances_instance_check" CHECK (("service_instances"."instance" IS NULL OR "service_instances"."instance" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "service_instances_previous_end_check" CHECK ("service_instances"."previous_end" IN ('crash', 'memory', 'clean', 'first'))
);
--> statement-breakpoint
CREATE TABLE "slo_counts_day" (
	"day" timestamp (3) with time zone NOT NULL,
	"objective" text NOT NULL,
	"market" text NOT NULL,
	"population" text NOT NULL,
	"good" bigint NOT NULL,
	"total" bigint NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"merged" boolean DEFAULT false NOT NULL,
	CONSTRAINT "slo_counts_day_day_objective_market_population_pk" PRIMARY KEY("day","objective","market","population"),
	CONSTRAINT "slo_counts_day_objective_check" CHECK (("slo_counts_day"."objective" IS NULL OR "slo_counts_day"."objective" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "slo_counts_day_market_check" CHECK (("slo_counts_day"."market" IS NULL OR "slo_counts_day"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "slo_counts_day_population_check" CHECK (("slo_counts_day"."population" IS NULL OR "slo_counts_day"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "slo_counts_day_good_check" CHECK ("slo_counts_day"."good" <= "slo_counts_day"."total")
);
--> statement-breakpoint
CREATE TABLE "slo_counts_hour" (
	"hour" timestamp (3) with time zone NOT NULL,
	"objective" text NOT NULL,
	"market" text NOT NULL,
	"population" text NOT NULL,
	"good" bigint NOT NULL,
	"total" bigint NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slo_counts_hour_hour_objective_market_population_pk" PRIMARY KEY("hour","objective","market","population"),
	CONSTRAINT "slo_counts_hour_objective_check" CHECK (("slo_counts_hour"."objective" IS NULL OR "slo_counts_hour"."objective" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "slo_counts_hour_market_check" CHECK (("slo_counts_hour"."market" IS NULL OR "slo_counts_hour"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "slo_counts_hour_population_check" CHECK (("slo_counts_hour"."population" IS NULL OR "slo_counts_hour"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "slo_counts_hour_good_check" CHECK ("slo_counts_hour"."good" <= "slo_counts_hour"."total")
);
--> statement-breakpoint
CREATE TABLE "slo_counts_minute" (
	"minute" timestamp (3) with time zone NOT NULL,
	"objective" text NOT NULL,
	"market" text NOT NULL,
	"population" text NOT NULL,
	"good" bigint NOT NULL,
	"total" bigint NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slo_counts_minute_minute_objective_market_population_pk" PRIMARY KEY("minute","objective","market","population"),
	CONSTRAINT "slo_counts_minute_objective_check" CHECK (("slo_counts_minute"."objective" IS NULL OR "slo_counts_minute"."objective" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "slo_counts_minute_market_check" CHECK (("slo_counts_minute"."market" IS NULL OR "slo_counts_minute"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "slo_counts_minute_population_check" CHECK (("slo_counts_minute"."population" IS NULL OR "slo_counts_minute"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "slo_counts_minute_good_check" CHECK ("slo_counts_minute"."good" <= "slo_counts_minute"."total")
);
--> statement-breakpoint
CREATE TABLE "span_rollups_day" (
	"day" timestamp (3) with time zone NOT NULL,
	"name" text NOT NULL,
	"dims_key" text NOT NULL,
	"market" text,
	"population" text,
	"channel" text,
	"port" text,
	"adapter" text,
	"model" text,
	"route" text,
	"stage" text,
	"work" text,
	"tool_name" text,
	"family" text,
	"effect_class" text,
	"outcome" text,
	"error_tag" text,
	"finish_reason" text,
	"cache" text,
	"count" bigint NOT NULL,
	"duration_sum" double precision NOT NULL,
	"duration_min" double precision NOT NULL,
	"duration_max" double precision NOT NULL,
	"d_scale" integer DEFAULT 3 NOT NULL,
	"d_zero" bigint DEFAULT 0 NOT NULL,
	"d_offset" integer DEFAULT 0 NOT NULL,
	"d_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ttft_count" bigint DEFAULT 0 NOT NULL,
	"t_scale" integer DEFAULT 3 NOT NULL,
	"t_zero" bigint DEFAULT 0 NOT NULL,
	"t_offset" integer DEFAULT 0 NOT NULL,
	"t_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"cached_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"reasoning_tokens" bigint DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"cost_unknown" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"merged" boolean DEFAULT false NOT NULL,
	CONSTRAINT "span_rollups_day_day_name_dims_key_pk" PRIMARY KEY("day","name","dims_key"),
	CONSTRAINT "span_rollups_day_name_check" CHECK (("span_rollups_day"."name" IS NULL OR "span_rollups_day"."name" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_market_check" CHECK (("span_rollups_day"."market" IS NULL OR "span_rollups_day"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_population_check" CHECK (("span_rollups_day"."population" IS NULL OR "span_rollups_day"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_channel_check" CHECK (("span_rollups_day"."channel" IS NULL OR "span_rollups_day"."channel" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_port_check" CHECK (("span_rollups_day"."port" IS NULL OR "span_rollups_day"."port" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_adapter_check" CHECK (("span_rollups_day"."adapter" IS NULL OR "span_rollups_day"."adapter" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_model_check" CHECK (("span_rollups_day"."model" IS NULL OR "span_rollups_day"."model" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_route_check" CHECK (("span_rollups_day"."route" IS NULL OR "span_rollups_day"."route" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_stage_check" CHECK (("span_rollups_day"."stage" IS NULL OR "span_rollups_day"."stage" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_work_check" CHECK (("span_rollups_day"."work" IS NULL OR "span_rollups_day"."work" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_toolName_check" CHECK (("span_rollups_day"."tool_name" IS NULL OR "span_rollups_day"."tool_name" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_family_check" CHECK (("span_rollups_day"."family" IS NULL OR "span_rollups_day"."family" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_effectClass_check" CHECK (("span_rollups_day"."effect_class" IS NULL OR "span_rollups_day"."effect_class" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_outcome_check" CHECK (("span_rollups_day"."outcome" IS NULL OR "span_rollups_day"."outcome" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_errorTag_check" CHECK (("span_rollups_day"."error_tag" IS NULL OR "span_rollups_day"."error_tag" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_finishReason_check" CHECK (("span_rollups_day"."finish_reason" IS NULL OR "span_rollups_day"."finish_reason" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_day_cache_check" CHECK (("span_rollups_day"."cache" IS NULL OR "span_rollups_day"."cache" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "span_rollups_hour" (
	"hour" timestamp (3) with time zone NOT NULL,
	"name" text NOT NULL,
	"dims_key" text NOT NULL,
	"market" text,
	"population" text,
	"channel" text,
	"port" text,
	"adapter" text,
	"model" text,
	"route" text,
	"stage" text,
	"work" text,
	"tool_name" text,
	"family" text,
	"effect_class" text,
	"outcome" text,
	"error_tag" text,
	"finish_reason" text,
	"cache" text,
	"count" bigint NOT NULL,
	"duration_sum" double precision NOT NULL,
	"duration_min" double precision NOT NULL,
	"duration_max" double precision NOT NULL,
	"d_scale" integer DEFAULT 3 NOT NULL,
	"d_zero" bigint DEFAULT 0 NOT NULL,
	"d_offset" integer DEFAULT 0 NOT NULL,
	"d_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ttft_count" bigint DEFAULT 0 NOT NULL,
	"t_scale" integer DEFAULT 3 NOT NULL,
	"t_zero" bigint DEFAULT 0 NOT NULL,
	"t_offset" integer DEFAULT 0 NOT NULL,
	"t_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"cached_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"reasoning_tokens" bigint DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"cost_unknown" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "span_rollups_hour_hour_name_dims_key_pk" PRIMARY KEY("hour","name","dims_key"),
	CONSTRAINT "span_rollups_hour_name_check" CHECK (("span_rollups_hour"."name" IS NULL OR "span_rollups_hour"."name" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_market_check" CHECK (("span_rollups_hour"."market" IS NULL OR "span_rollups_hour"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_population_check" CHECK (("span_rollups_hour"."population" IS NULL OR "span_rollups_hour"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_channel_check" CHECK (("span_rollups_hour"."channel" IS NULL OR "span_rollups_hour"."channel" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_port_check" CHECK (("span_rollups_hour"."port" IS NULL OR "span_rollups_hour"."port" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_adapter_check" CHECK (("span_rollups_hour"."adapter" IS NULL OR "span_rollups_hour"."adapter" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_model_check" CHECK (("span_rollups_hour"."model" IS NULL OR "span_rollups_hour"."model" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_route_check" CHECK (("span_rollups_hour"."route" IS NULL OR "span_rollups_hour"."route" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_stage_check" CHECK (("span_rollups_hour"."stage" IS NULL OR "span_rollups_hour"."stage" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_work_check" CHECK (("span_rollups_hour"."work" IS NULL OR "span_rollups_hour"."work" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_toolName_check" CHECK (("span_rollups_hour"."tool_name" IS NULL OR "span_rollups_hour"."tool_name" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_family_check" CHECK (("span_rollups_hour"."family" IS NULL OR "span_rollups_hour"."family" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_effectClass_check" CHECK (("span_rollups_hour"."effect_class" IS NULL OR "span_rollups_hour"."effect_class" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_outcome_check" CHECK (("span_rollups_hour"."outcome" IS NULL OR "span_rollups_hour"."outcome" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_errorTag_check" CHECK (("span_rollups_hour"."error_tag" IS NULL OR "span_rollups_hour"."error_tag" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_finishReason_check" CHECK (("span_rollups_hour"."finish_reason" IS NULL OR "span_rollups_hour"."finish_reason" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_hour_cache_check" CHECK (("span_rollups_hour"."cache" IS NULL OR "span_rollups_hour"."cache" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "span_rollups_minute" (
	"minute" timestamp (3) with time zone NOT NULL,
	"name" text NOT NULL,
	"dims_key" text NOT NULL,
	"market" text,
	"population" text,
	"channel" text,
	"port" text,
	"adapter" text,
	"model" text,
	"route" text,
	"stage" text,
	"work" text,
	"tool_name" text,
	"family" text,
	"effect_class" text,
	"outcome" text,
	"error_tag" text,
	"finish_reason" text,
	"cache" text,
	"count" bigint NOT NULL,
	"duration_sum" double precision NOT NULL,
	"duration_min" double precision NOT NULL,
	"duration_max" double precision NOT NULL,
	"d_scale" integer DEFAULT 3 NOT NULL,
	"d_zero" bigint DEFAULT 0 NOT NULL,
	"d_offset" integer DEFAULT 0 NOT NULL,
	"d_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ttft_count" bigint DEFAULT 0 NOT NULL,
	"t_scale" integer DEFAULT 3 NOT NULL,
	"t_zero" bigint DEFAULT 0 NOT NULL,
	"t_offset" integer DEFAULT 0 NOT NULL,
	"t_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"cached_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"reasoning_tokens" bigint DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"cost_unknown" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "span_rollups_minute_minute_name_dims_key_pk" PRIMARY KEY("minute","name","dims_key"),
	CONSTRAINT "span_rollups_minute_name_check" CHECK (("span_rollups_minute"."name" IS NULL OR "span_rollups_minute"."name" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_market_check" CHECK (("span_rollups_minute"."market" IS NULL OR "span_rollups_minute"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_population_check" CHECK (("span_rollups_minute"."population" IS NULL OR "span_rollups_minute"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_channel_check" CHECK (("span_rollups_minute"."channel" IS NULL OR "span_rollups_minute"."channel" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_port_check" CHECK (("span_rollups_minute"."port" IS NULL OR "span_rollups_minute"."port" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_adapter_check" CHECK (("span_rollups_minute"."adapter" IS NULL OR "span_rollups_minute"."adapter" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_model_check" CHECK (("span_rollups_minute"."model" IS NULL OR "span_rollups_minute"."model" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_route_check" CHECK (("span_rollups_minute"."route" IS NULL OR "span_rollups_minute"."route" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_stage_check" CHECK (("span_rollups_minute"."stage" IS NULL OR "span_rollups_minute"."stage" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_work_check" CHECK (("span_rollups_minute"."work" IS NULL OR "span_rollups_minute"."work" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_toolName_check" CHECK (("span_rollups_minute"."tool_name" IS NULL OR "span_rollups_minute"."tool_name" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_family_check" CHECK (("span_rollups_minute"."family" IS NULL OR "span_rollups_minute"."family" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_effectClass_check" CHECK (("span_rollups_minute"."effect_class" IS NULL OR "span_rollups_minute"."effect_class" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_outcome_check" CHECK (("span_rollups_minute"."outcome" IS NULL OR "span_rollups_minute"."outcome" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_errorTag_check" CHECK (("span_rollups_minute"."error_tag" IS NULL OR "span_rollups_minute"."error_tag" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_finishReason_check" CHECK (("span_rollups_minute"."finish_reason" IS NULL OR "span_rollups_minute"."finish_reason" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "span_rollups_minute_cache_check" CHECK (("span_rollups_minute"."cache" IS NULL OR "span_rollups_minute"."cache" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
CREATE TABLE "usage_accounts" (
	"identity_ref" text PRIMARY KEY NOT NULL,
	"person_ref" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"population" text NOT NULL,
	"plan" text DEFAULT 'none' NOT NULL,
	"signed_up_at" timestamp (3) with time zone NOT NULL,
	"signup_day" text NOT NULL,
	"activated_at" timestamp (3) with time zone,
	"first_value_kind" text,
	"first_value_ms" bigint,
	"first_bubble_ms" bigint,
	"first_ask_ms" bigint,
	"subnational" text DEFAULT 'unknown' NOT NULL,
	"subnational_source" text DEFAULT 'none' NOT NULL,
	"last_active_at" timestamp (3) with time zone,
	"last_active_day" text,
	"last_moment_at" timestamp (3) with time zone,
	"session_started_at" timestamp (3) with time zone,
	"session_events" integer DEFAULT 0 NOT NULL,
	"session_engaged" boolean DEFAULT false NOT NULL,
	"last_counted_minute" bigint,
	"active_days" integer DEFAULT 0 NOT NULL,
	"active_day_bits" bigint DEFAULT 0 NOT NULL,
	"active_week_bits" bigint DEFAULT 0 NOT NULL,
	"active_month_bits" bigint DEFAULT 0 NOT NULL,
	"sessions" integer DEFAULT 0 NOT NULL,
	"engaged_sessions" integer DEFAULT 0 NOT NULL,
	"session_ms" bigint DEFAULT 0 NOT NULL,
	"active_minutes" integer DEFAULT 0 NOT NULL,
	"agent_ms" bigint DEFAULT 0 NOT NULL,
	"turns" integer DEFAULT 0 NOT NULL,
	"failed_turns" integer DEFAULT 0 NOT NULL,
	"bubbles_out" integer DEFAULT 0 NOT NULL,
	"inbound_by_kind" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tool_calls_by_family" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tasks_by_kind" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"value_events" integer DEFAULT 0 NOT NULL,
	"value_by_family" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"approvals_asked" integer DEFAULT 0 NOT NULL,
	"approvals_granted" integer DEFAULT 0 NOT NULL,
	"approvals_denied" integer DEFAULT 0 NOT NULL,
	"proactive_received" integer DEFAULT 0 NOT NULL,
	"proactive_answered" integer DEFAULT 0 NOT NULL,
	"browser_ms" bigint DEFAULT 0 NOT NULL,
	"stopped_at" timestamp (3) with time zone,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_accounts_identity_ref_check" CHECK ("usage_accounts"."identity_ref" ~ '^[a-f0-9]{32}$'),
	CONSTRAINT "usage_accounts_person_ref_check" CHECK ("usage_accounts"."person_ref" ~ '^[a-f0-9]{32}$'),
	CONSTRAINT "usage_accounts_market_code_check" CHECK (("usage_accounts"."market" IS NULL OR "usage_accounts"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "usage_accounts_channel_code_check" CHECK (("usage_accounts"."channel" IS NULL OR "usage_accounts"."channel" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "usage_accounts_population_code_check" CHECK (("usage_accounts"."population" IS NULL OR "usage_accounts"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "usage_accounts_plan_code_check" CHECK (("usage_accounts"."plan" IS NULL OR "usage_accounts"."plan" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "usage_accounts_signup_day_check" CHECK (("usage_accounts"."signup_day" IS NULL OR "usage_accounts"."signup_day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')),
	CONSTRAINT "usage_accounts_first_value_code_check" CHECK (("usage_accounts"."first_value_kind" IS NULL OR "usage_accounts"."first_value_kind" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "usage_accounts_subnational_code_check" CHECK ("usage_accounts"."subnational" = 'unknown' OR ("usage_accounts"."subnational" ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$' AND "usage_accounts"."subnational" NOT LIKE 'IN-%' AND "usage_accounts"."market" IS DISTINCT FROM 'in')),
	CONSTRAINT "usage_accounts_subnational_source_code_check" CHECK (("usage_accounts"."subnational_source" IS NULL OR "usage_accounts"."subnational_source" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "usage_accounts_last_day_check" CHECK (("usage_accounts"."last_active_day" IS NULL OR "usage_accounts"."last_active_day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')),
	CONSTRAINT "usage_accounts_inbound_map_check" CHECK ((jsonb_typeof("usage_accounts"."inbound_by_kind") = 'object' AND NOT jsonb_path_exists("usage_accounts"."inbound_by_kind", 'strict $.** ? (@.type() == "string" || @.type() == "boolean" || @.type() == "array")') AND NOT jsonb_path_exists("usage_accounts"."inbound_by_kind", 'lax $.keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))') AND NOT jsonb_path_exists("usage_accounts"."inbound_by_kind", 'lax $.* ? (@.type() == "object").keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))'))),
	CONSTRAINT "usage_accounts_tool_map_check" CHECK ((jsonb_typeof("usage_accounts"."tool_calls_by_family") = 'object' AND NOT jsonb_path_exists("usage_accounts"."tool_calls_by_family", 'strict $.** ? (@.type() == "string" || @.type() == "boolean" || @.type() == "array")') AND NOT jsonb_path_exists("usage_accounts"."tool_calls_by_family", 'lax $.keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))') AND NOT jsonb_path_exists("usage_accounts"."tool_calls_by_family", 'lax $.* ? (@.type() == "object").keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))'))),
	CONSTRAINT "usage_accounts_task_map_check" CHECK ((jsonb_typeof("usage_accounts"."tasks_by_kind") = 'object' AND NOT jsonb_path_exists("usage_accounts"."tasks_by_kind", 'strict $.** ? (@.type() == "string" || @.type() == "boolean" || @.type() == "array")') AND NOT jsonb_path_exists("usage_accounts"."tasks_by_kind", 'lax $.keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))') AND NOT jsonb_path_exists("usage_accounts"."tasks_by_kind", 'lax $.* ? (@.type() == "object").keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))'))),
	CONSTRAINT "usage_accounts_value_map_check" CHECK ((jsonb_typeof("usage_accounts"."value_by_family") = 'object' AND NOT jsonb_path_exists("usage_accounts"."value_by_family", 'strict $.** ? (@.type() == "string" || @.type() == "boolean" || @.type() == "array")') AND NOT jsonb_path_exists("usage_accounts"."value_by_family", 'lax $.keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))') AND NOT jsonb_path_exists("usage_accounts"."value_by_family", 'lax $.* ? (@.type() == "object").keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))')))
);
--> statement-breakpoint
CREATE TABLE "usage_days" (
	"identity_ref" text NOT NULL,
	"day" text NOT NULL,
	"person_ref" text NOT NULL,
	"market" text NOT NULL,
	"channel" text NOT NULL,
	"population" text NOT NULL,
	"sessions" integer DEFAULT 0 NOT NULL,
	"engaged_sessions" integer DEFAULT 0 NOT NULL,
	"session_ms" bigint DEFAULT 0 NOT NULL,
	"active_minutes" integer DEFAULT 0 NOT NULL,
	"agent_ms" bigint DEFAULT 0 NOT NULL,
	"turns" integer DEFAULT 0 NOT NULL,
	"failed_turns" integer DEFAULT 0 NOT NULL,
	"bubbles_out" integer DEFAULT 0 NOT NULL,
	"inbound_by_kind" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tool_calls_by_family" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tasks_by_kind" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"value_events" integer DEFAULT 0 NOT NULL,
	"value_by_family" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"approvals_asked" integer DEFAULT 0 NOT NULL,
	"approvals_granted" integer DEFAULT 0 NOT NULL,
	"approvals_denied" integer DEFAULT 0 NOT NULL,
	"proactive_received" integer DEFAULT 0 NOT NULL,
	"proactive_answered" integer DEFAULT 0 NOT NULL,
	"browser_ms" bigint DEFAULT 0 NOT NULL,
	"delivered_scale" integer DEFAULT 3 NOT NULL,
	"delivered_zero" bigint DEFAULT 0 NOT NULL,
	"delivered_offset" integer DEFAULT 0 NOT NULL,
	"delivered_counts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_days_identity_ref_day_pk" PRIMARY KEY("identity_ref","day"),
	CONSTRAINT "usage_days_identity_ref_check" CHECK ("usage_days"."identity_ref" ~ '^[a-f0-9]{32}$'),
	CONSTRAINT "usage_days_person_ref_check" CHECK ("usage_days"."person_ref" ~ '^[a-f0-9]{32}$'),
	CONSTRAINT "usage_days_day_check" CHECK (("usage_days"."day" IS NULL OR "usage_days"."day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')),
	CONSTRAINT "usage_days_market_code_check" CHECK (("usage_days"."market" IS NULL OR "usage_days"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "usage_days_channel_code_check" CHECK (("usage_days"."channel" IS NULL OR "usage_days"."channel" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "usage_days_population_code_check" CHECK (("usage_days"."population" IS NULL OR "usage_days"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "usage_days_delivered_counts_check" CHECK (jsonb_typeof("usage_days"."delivered_counts") = 'array'),
	CONSTRAINT "usage_days_inbound_map_check" CHECK ((jsonb_typeof("usage_days"."inbound_by_kind") = 'object' AND NOT jsonb_path_exists("usage_days"."inbound_by_kind", 'strict $.** ? (@.type() == "string" || @.type() == "boolean" || @.type() == "array")') AND NOT jsonb_path_exists("usage_days"."inbound_by_kind", 'lax $.keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))') AND NOT jsonb_path_exists("usage_days"."inbound_by_kind", 'lax $.* ? (@.type() == "object").keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))'))),
	CONSTRAINT "usage_days_tool_map_check" CHECK ((jsonb_typeof("usage_days"."tool_calls_by_family") = 'object' AND NOT jsonb_path_exists("usage_days"."tool_calls_by_family", 'strict $.** ? (@.type() == "string" || @.type() == "boolean" || @.type() == "array")') AND NOT jsonb_path_exists("usage_days"."tool_calls_by_family", 'lax $.keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))') AND NOT jsonb_path_exists("usage_days"."tool_calls_by_family", 'lax $.* ? (@.type() == "object").keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))'))),
	CONSTRAINT "usage_days_task_map_check" CHECK ((jsonb_typeof("usage_days"."tasks_by_kind") = 'object' AND NOT jsonb_path_exists("usage_days"."tasks_by_kind", 'strict $.** ? (@.type() == "string" || @.type() == "boolean" || @.type() == "array")') AND NOT jsonb_path_exists("usage_days"."tasks_by_kind", 'lax $.keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))') AND NOT jsonb_path_exists("usage_days"."tasks_by_kind", 'lax $.* ? (@.type() == "object").keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))'))),
	CONSTRAINT "usage_days_value_map_check" CHECK ((jsonb_typeof("usage_days"."value_by_family") = 'object' AND NOT jsonb_path_exists("usage_days"."value_by_family", 'strict $.** ? (@.type() == "string" || @.type() == "boolean" || @.type() == "array")') AND NOT jsonb_path_exists("usage_days"."value_by_family", 'lax $.keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))') AND NOT jsonb_path_exists("usage_days"."value_by_family", 'lax $.* ? (@.type() == "object").keyvalue() ? (!(@.key like_regex "^[a-z0-9][a-z0-9_.-]{0,63}$"))')))
);
--> statement-breakpoint
ALTER TABLE "cost_ledger" ADD COLUMN "work" text;--> statement-breakpoint
ALTER TABLE "cost_ledger" ADD COLUMN "population" text;--> statement-breakpoint
ALTER TABLE "cost_ledger" ADD COLUMN "person_ref" text;--> statement-breakpoint
ALTER TABLE "cost_ledger" ADD COLUMN "cpu_seconds" double precision;--> statement-breakpoint
ALTER TABLE "cost_ledger" ADD COLUMN "memory_gb_seconds" double precision;--> statement-breakpoint
ALTER TABLE "telemetry_points" ADD COLUMN "ingested_at" timestamp (3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "telemetry_rollups" ADD COLUMN "h_scale" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "telemetry_rollups" ADD COLUMN "h_zero" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "telemetry_rollups" ADD COLUMN "h_offset" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "telemetry_rollups" ADD COLUMN "h_counts" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "telemetry_rollups" ADD COLUMN "updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "telemetry_spans" ADD COLUMN "ingested_at" timestamp (3) with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "code_recipe_runs" ADD CONSTRAINT "code_recipe_runs_recipe_id_code_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."code_recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_recipe_runs" ADD CONSTRAINT "code_recipe_runs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_recipes" ADD CONSTRAINT "code_recipes_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_recipes" ADD CONSTRAINT "code_recipes_task_id_background_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."background_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_jobs" ADD CONSTRAINT "compute_jobs_task_id_background_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."background_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_jobs" ADD CONSTRAINT "compute_jobs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_jobs" ADD CONSTRAINT "compute_jobs_project_id_compute_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."compute_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_machines" ADD CONSTRAINT "compute_machines_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_machines" ADD CONSTRAINT "compute_machines_project_id_compute_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."compute_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_projects" ADD CONSTRAINT "compute_projects_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compute_snapshots" ADD CONSTRAINT "compute_snapshots_project_id_compute_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."compute_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ops_alert_events_at_idx" ON "ops_alert_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "ops_alert_events_rule_idx" ON "ops_alert_events" USING btree ("rule","at");--> statement-breakpoint
CREATE UNIQUE INDEX "code_recipe_runs_key_uidx" ON "code_recipe_runs" USING btree ("run_key");--> statement-breakpoint
CREATE INDEX "code_recipe_runs_recipe_idx" ON "code_recipe_runs" USING btree ("recipe_id","created_at");--> statement-breakpoint
CREATE INDEX "code_recipe_runs_due_idx" ON "code_recipe_runs" USING btree ("status","lease_until");--> statement-breakpoint
CREATE INDEX "code_recipe_runs_conversation_idx" ON "code_recipe_runs" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "code_recipes_name_uidx" ON "code_recipes" USING btree ("conversation_id","name_key") WHERE "code_recipes"."status" IN ('active', 'paused');--> statement-breakpoint
CREATE INDEX "code_recipes_conversation_idx" ON "code_recipes" USING btree ("conversation_id","status");--> statement-breakpoint
CREATE INDEX "code_recipes_user_idx" ON "code_recipes" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "code_recipes_expiry_idx" ON "code_recipes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "compute_jobs_conversation_idx" ON "compute_jobs" USING btree ("conversation_id","started_at");--> statement-breakpoint
CREATE INDEX "compute_machines_open_idx" ON "compute_machines" USING btree ("deadline_at") WHERE "compute_machines"."state" = 'claimed';--> statement-breakpoint
CREATE INDEX "compute_machines_conversation_idx" ON "compute_machines" USING btree ("conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_projects_ref_uidx" ON "compute_projects" USING btree ("ref");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_projects_conversation_uidx" ON "compute_projects" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "compute_projects_used_idx" ON "compute_projects" USING btree ("last_used_at");--> statement-breakpoint
CREATE UNIQUE INDEX "compute_snapshots_object_uidx" ON "compute_snapshots" USING btree ("object_key");--> statement-breakpoint
CREATE INDEX "compute_snapshots_project_idx" ON "compute_snapshots" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "cost_daily_day_idx" ON "cost_daily" USING btree ("day");--> statement-breakpoint
CREATE UNIQUE INDEX "fixed_costs_item_idx" ON "fixed_costs" USING btree ("month","vendor","item","market");--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_invoices_item_idx" ON "vendor_invoices" USING btree ("month","vendor","project");--> statement-breakpoint
CREATE INDEX "kpi_daily_market_idx" ON "kpi_daily" USING btree ("market","day");--> statement-breakpoint
CREATE INDEX "load_15m_bucket_idx" ON "load_15m" USING btree ("bucket");--> statement-breakpoint
CREATE INDEX "telemetry_rollups_day_name_idx" ON "telemetry_rollups_day" USING btree ("name","day");--> statement-breakpoint
CREATE INDEX "telemetry_rollups_minute_name_idx" ON "telemetry_rollups_minute" USING btree ("name","minute");--> statement-breakpoint
CREATE INDEX "service_instances_replica_idx" ON "service_instances" USING btree ("service_class","instance","started_at");--> statement-breakpoint
CREATE INDEX "service_instances_started_idx" ON "service_instances" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "slo_counts_day_objective_idx" ON "slo_counts_day" USING btree ("objective","day");--> statement-breakpoint
CREATE INDEX "slo_counts_hour_objective_idx" ON "slo_counts_hour" USING btree ("objective","hour");--> statement-breakpoint
CREATE INDEX "slo_counts_minute_objective_idx" ON "slo_counts_minute" USING btree ("objective","minute");--> statement-breakpoint
CREATE INDEX "span_rollups_day_name_idx" ON "span_rollups_day" USING btree ("name","day");--> statement-breakpoint
CREATE INDEX "span_rollups_hour_name_idx" ON "span_rollups_hour" USING btree ("name","hour");--> statement-breakpoint
CREATE INDEX "span_rollups_minute_name_idx" ON "span_rollups_minute" USING btree ("name","minute");--> statement-breakpoint
CREATE INDEX "usage_accounts_person_idx" ON "usage_accounts" USING btree ("person_ref");--> statement-breakpoint
CREATE INDEX "usage_accounts_market_idx" ON "usage_accounts" USING btree ("market","signup_day");--> statement-breakpoint
CREATE INDEX "usage_days_day_idx" ON "usage_days" USING btree ("day","market");--> statement-breakpoint
CREATE INDEX "usage_days_person_idx" ON "usage_days" USING btree ("person_ref");--> statement-breakpoint
CREATE INDEX "cost_ledger_person_idx" ON "cost_ledger" USING btree ("person_ref","at");--> statement-breakpoint
CREATE INDEX "telemetry_points_ingested_idx" ON "telemetry_points" USING btree ("ingested_at");--> statement-breakpoint
CREATE INDEX "telemetry_spans_ingested_idx" ON "telemetry_spans" USING btree ("ingested_at");--> statement-breakpoint
ALTER TABLE "cost_ledger" ADD CONSTRAINT "cost_ledger_work_code_check" CHECK (("cost_ledger"."work" IS NULL OR "cost_ledger"."work" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'));--> statement-breakpoint
ALTER TABLE "cost_ledger" ADD CONSTRAINT "cost_ledger_population_code_check" CHECK (("cost_ledger"."population" IS NULL OR "cost_ledger"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'));--> statement-breakpoint
ALTER TABLE "cost_ledger" ADD CONSTRAINT "cost_ledger_person_ref_check" CHECK (("cost_ledger"."person_ref" IS NULL OR "cost_ledger"."person_ref" ~ '^[a-f0-9]{16,64}$'));
--> statement-breakpoint
-- The operator API's two login roles and exactly what each may read (decision OV21), from
-- `opsRoleStatements()` in db/services/observability/grants.ts. Each logs in with no password until
-- one is set by hand on the host (docs/deployment.md), so nothing can use either before that.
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
GRANT SELECT ON "slo_counts_minute" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "slo_counts_hour" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "slo_counts_day" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "load_15m" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "load_daily" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "rollup_watermarks" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ON "service_instances" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ("id", "at", "market", "port", "adapter", "kind", "model", "route", "attempt", "work", "population", "input_tokens", "cached_tokens", "cache_write_tokens", "output_tokens", "reasoning_tokens", "audio_seconds", "calls", "cost_micros", "unknown_reason", "cpu_seconds", "memory_gb_seconds") ON "cost_ledger" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ("market", "window_start", "known_micros", "unknown_calls", "updated_at") ON "cost_spend_windows" TO "ops_reader";--> statement-breakpoint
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
GRANT SELECT ON "slo_counts_minute" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "slo_counts_hour" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "slo_counts_day" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "load_15m" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "load_daily" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "rollup_watermarks" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ON "service_instances" TO "ops_person_reader";--> statement-breakpoint
GRANT SELECT ("market", "window_start", "known_micros", "unknown_calls", "updated_at") ON "cost_spend_windows" TO "ops_person_reader";--> statement-breakpoint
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