CREATE TABLE "eq_day_counts" (
	"day" text NOT NULL,
	"market" text NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "eq_day_counts_day_market_name_code_pk" PRIMARY KEY("day","market","name","code"),
	CONSTRAINT "eq_day_counts_day_check" CHECK ("eq_day_counts"."day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "eq_day_counts_market_check" CHECK (("eq_day_counts"."market" IS NULL OR "eq_day_counts"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "eq_day_counts_name_check" CHECK ("eq_day_counts"."name" ~ '^eq\.[a-z_]+$'),
	CONSTRAINT "eq_day_counts_code_check" CHECK (("eq_day_counts"."code" IS NULL OR "eq_day_counts"."code" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')),
	CONSTRAINT "eq_day_counts_count_check" CHECK ("eq_day_counts"."count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "kpi_followups_daily" (
	"day" text NOT NULL,
	"market" text NOT NULL,
	"care_sent" integer DEFAULT 0 NOT NULL,
	"care_answered" integer DEFAULT 0 NOT NULL,
	"care_offered" integer DEFAULT 0 NOT NULL,
	"care_taken" integer DEFAULT 0 NOT NULL,
	"care_reacted" integer DEFAULT 0 NOT NULL,
	"checkins_stopped" integer DEFAULT 0 NOT NULL,
	"logistics_sent" integer DEFAULT 0 NOT NULL,
	"logistics_answered" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kpi_followups_daily_day_market_pk" PRIMARY KEY("day","market"),
	CONSTRAINT "kpi_followups_daily_day_check" CHECK ("kpi_followups_daily"."day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "kpi_followups_daily_market_check" CHECK (("kpi_followups_daily"."market" IS NULL OR "kpi_followups_daily"."market" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'))
);
--> statement-breakpoint
ALTER TABLE "consent_records" DROP CONSTRAINT "consent_records_scope_check";--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "warmth_held_until" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_scope_check" CHECK ("consent_records"."scope" IN ('ai_processing', 'proactive', 'health_facts', 'proactive_help', 'checkins'));