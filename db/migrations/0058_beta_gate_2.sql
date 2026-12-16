CREATE TABLE "incognito_windows" (
	"conversation_id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"subject_hash" text NOT NULL,
	"started_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "privacy_choices" (
	"user_id" text PRIMARY KEY NOT NULL,
	"voice_audio" text NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "privacy_choices_voice_audio_check" CHECK ("privacy_choices"."voice_audio" IN ('keep', 'drop'))
);
--> statement-breakpoint
ALTER TABLE "eq_day_counts" DROP CONSTRAINT "eq_day_counts_name_check";--> statement-breakpoint
ALTER TABLE "ops_alert_events" ADD COLUMN "verdict" text;--> statement-breakpoint
ALTER TABLE "app_deletions" ADD COLUMN "sessions_ended_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "cost_spend_windows" ADD COLUMN "population" text;--> statement-breakpoint
ALTER TABLE "conversation_messages" ADD COLUMN "attempt" jsonb;--> statement-breakpoint
ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "state_tainted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduled_agent_runs" ADD COLUMN "tainted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduled_agent_runs" ADD COLUMN "taint_taken" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduled_agent_runs" ADD COLUMN "readable_addresses" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "incognito_windows" ADD CONSTRAINT "incognito_windows_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incognito_windows" ADD CONSTRAINT "incognito_windows_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_choices" ADD CONSTRAINT "privacy_choices_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incognito_windows_user_idx" ON "incognito_windows" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "incognito_windows_subject_idx" ON "incognito_windows" USING btree ("subject_hash");--> statement-breakpoint
CREATE INDEX "app_deletions_sessions_owed_idx" ON "app_deletions" USING btree ("deleted_here_at") WHERE "app_deletions"."scope" = 'disconnect' AND "app_deletions"."sessions_ended_at" IS NULL;--> statement-breakpoint
-- Before one task per chain leg holds (decisions RW10 and B2X1): two looks of one chain that overlapped
-- could each start the same leg. Any such twin already here keeps its rows and its work, and only
-- its key moves aside, so the index can be made. The earliest keeps the key the chain finds it by.
UPDATE "background_tasks" AS "twin" SET "origin_turn_key" = "twin"."origin_turn_key" || ':twin:' || "twin"."id"::text FROM (SELECT "id", row_number() OVER (PARTITION BY "origin_turn_key" ORDER BY "created_at", "id") AS "place" FROM "background_tasks" WHERE "origin_turn_key" LIKE 'chain:%' AND "id" = "root_id") AS "legs" WHERE "twin"."id" = "legs"."id" AND "legs"."place" > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "background_tasks_chain_leg_uidx" ON "background_tasks" USING btree ("origin_turn_key") WHERE "background_tasks"."origin_turn_key" LIKE 'chain:%' AND "background_tasks"."id" = "background_tasks"."root_id";--> statement-breakpoint
ALTER TABLE "ops_alert_events" ADD CONSTRAINT "ops_alert_events_verdict_check" CHECK ("ops_alert_events"."verdict" IS NULL OR "ops_alert_events"."verdict" IN ('real', 'false', 'unsure'));--> statement-breakpoint
ALTER TABLE "cost_spend_windows" ADD CONSTRAINT "cost_spend_windows_population_code_check" CHECK (("cost_spend_windows"."population" IS NULL OR "cost_spend_windows"."population" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'));--> statement-breakpoint
ALTER TABLE "eq_day_counts" ADD CONSTRAINT "eq_day_counts_name_check" CHECK ("eq_day_counts"."name" ~ '^(eq|memory)\.[a-z_]+$');--> statement-breakpoint
-- The window rows' group, so a view's floor counts the testers and public active in the window
-- itself and never reads whose row it is (TP-SMALL-CELLS, decision OP2). Exactly the lines
-- `opsRoleStatements()` in db/services/observability/grants.ts now makes for this table.
GRANT SELECT ("market", "window_start", "known_micros", "unknown_calls", "population", "updated_at") ON "cost_spend_windows" TO "ops_reader";--> statement-breakpoint
GRANT SELECT ("market", "window_start", "known_micros", "unknown_calls", "population", "updated_at") ON "cost_spend_windows" TO "ops_person_reader";
