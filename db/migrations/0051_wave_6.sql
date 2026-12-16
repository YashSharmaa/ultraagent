CREATE TABLE "live_locations" (
	"conversation_id" uuid NOT NULL,
	"provider_message_id" text NOT NULL,
	"latitude" double precision NOT NULL,
	"longitude" double precision NOT NULL,
	"live_until" timestamp (3) with time zone NOT NULL,
	"moves" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "living_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"provider_message_id" text,
	"outbound_id" bigint,
	"content_hash" text,
	"render_hash" text,
	"edit_count" integer DEFAULT 0 NOT NULL,
	"edits_on_message" integer DEFAULT 0 NOT NULL,
	"moves" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp (3) with time zone,
	"last_edit_at" timestamp (3) with time zone,
	"last_change_at" timestamp (3) with time zone,
	"last_moved_at" timestamp (3) with time zone,
	"stage" text,
	"stage_at" timestamp (3) with time zone,
	"notice" text,
	"pinned" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'live' NOT NULL,
	"lease_until" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "living_messages_kind_check" CHECK ("living_messages"."kind" IN ('job', 'board', 'screen', 'checklist')),
	CONSTRAINT "living_messages_status_check" CHECK ("living_messages"."status" IN ('live', 'settled', 'gone'))
);
--> statement-breakpoint
CREATE TABLE "outage_notices" (
	"outage_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"task_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"routine_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"missed" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"time_named" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"retry_at" timestamp (3) with time zone,
	"sent_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outage_notices_outage_id_conversation_id_pk" PRIMARY KEY("outage_id","conversation_id"),
	CONSTRAINT "outage_notices_status_check" CHECK ("outage_notices"."status" IN ('pending', 'sent', 'dropped'))
);
--> statement-breakpoint
CREATE TABLE "outages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"ended_at" timestamp (3) with time zone,
	"detected_by" text NOT NULL,
	"recovered_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outages_detected_by_check" CHECK ("outages"."detected_by" IN ('heartbeat', 'shutdown'))
);
--> statement-breakpoint
CREATE TABLE "connector_consents" (
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"consented_at" timestamp (3) with time zone NOT NULL,
	"nudged_at" timestamp (3) with time zone,
	CONSTRAINT "connector_consents_user_id_provider_pk" PRIMARY KEY("user_id","provider")
);
--> statement-breakpoint
ALTER TABLE "live_handoffs" ADD COLUMN "kind" text DEFAULT 'handoff' NOT NULL;--> statement-breakpoint
ALTER TABLE "live_handoffs" ADD COLUMN "taken_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "live_handoffs" ADD COLUMN "returned_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "conversation_messages" ADD COLUMN "occurred_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "monitors" ADD COLUMN "at_night" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduled_agent_jobs" ADD COLUMN "state" text;--> statement-breakpoint
ALTER TABLE "scheduled_agent_runs" ADD COLUMN "steps_used" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "live_locations" ADD CONSTRAINT "live_locations_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "living_messages" ADD CONSTRAINT "living_messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outage_notices" ADD CONSTRAINT "outage_notices_outage_id_outages_id_fk" FOREIGN KEY ("outage_id") REFERENCES "public"."outages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outage_notices" ADD CONSTRAINT "outage_notices_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connector_consents" ADD CONSTRAINT "connector_consents_user_id_provider_connector_accounts_user_id_provider_fk" FOREIGN KEY ("user_id","provider") REFERENCES "public"."connector_accounts"("user_id","provider") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "live_locations_share_uidx" ON "live_locations" USING btree ("conversation_id","provider_message_id");--> statement-breakpoint
CREATE INDEX "live_locations_until_idx" ON "live_locations" USING btree ("live_until");--> statement-breakpoint
CREATE UNIQUE INDEX "living_messages_subject_uidx" ON "living_messages" USING btree ("conversation_id","kind","subject_id");--> statement-breakpoint
CREATE INDEX "living_messages_live_idx" ON "living_messages" USING btree ("updated_at") WHERE "living_messages"."status" = 'live';--> statement-breakpoint
CREATE INDEX "outage_notices_due_idx" ON "outage_notices" USING btree ("status","retry_at");--> statement-breakpoint
CREATE INDEX "outages_recovery_idx" ON "outages" USING btree ("recovered_at","started_at");--> statement-breakpoint
CREATE INDEX "connector_consents_consented_idx" ON "connector_consents" USING btree ("consented_at");--> statement-breakpoint
ALTER TABLE "live_handoffs" ADD CONSTRAINT "live_handoffs_taken_check" CHECK ("live_handoffs"."taken_at" is null or "live_handoffs"."kind" = 'watch');